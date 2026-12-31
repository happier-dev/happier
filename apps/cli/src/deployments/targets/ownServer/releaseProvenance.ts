import { constants } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, dirname, join, posix, relative, win32 } from 'node:path';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { OwnServerDeploymentImageArchiveV1 } from '@happier-dev/deployments/contracts/v1';
import { readNativeComposeArchiveTransportIdentity, verifyNativeComposeImageArchive,
    type NativeComposeImageArchive } from '@/daemon/local/services/launch/nativeComposeImageIdentity';
import { resolveDeploymentSourcePathForHost, type DeploymentSourceAdmissionForHost } from './exactCommitRelease';
import { filesystemPathComparisonKey, isFilesystemPathAbsolute, normalizeFilesystemPathForPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { readStoragePathIdentity, removeStoragePath } from '@/storage/trash/removeStoragePath';
import { readStoragePathCapacity } from '@/storage/pathCapacity';
import { withConfinedWorkspaceSyncParent } from '@/workspaces/sync/workspaceSyncConfinedFileSystem';
import type { PreparedFilesystemReadFile } from '@/machines/transfer/preparedFilesystemTransferScope';
import { readOwnServerDeploymentEnvironmentIdForHost, resolveOwnServerDeploymentEnvironmentInstanceIdForHost } from './paths';

type ArchivePlacement = Pick<DeploymentSourceAdmissionForHost, 'deploymentRoot' | 'environmentInstanceId' | 'deploymentId' | 'restorationForDeploymentId'>
    & Readonly<{ candidateFolder?: true }>;
const archiveDirectory = (placement: ArchivePlacement) => placement.candidateFolder ? 'folder-snapshots' : 'image-archives';
type ArchiveAdmission = ArchivePlacement & Pick<DeploymentSourceAdmissionForHost, 'machineId' | 'installationId'>;

function identityMismatch(): never {
    throw new PluginError({ code: 'native_failed', message: 'The deployment image archive does not match its recorded identity',
        details: { reason: 'deployment_image_archive_identity_mismatch' } });
}

function custodyRequired(): never {
    throw new PluginError({ code: 'filesystem_transfer_custody_required',
        message: 'The image archive is outside the admitted deployment receipt' });
}

/** Builder adoption and receiving import derive the same host-only operation root.
 * Keeping archives outside source releases preserves unchanged source bind semantics. */
export function resolveOwnServerImageArchivePathForHost(admission: ArchivePlacement, sha256: string): Readonly<{ rootPath: string; path: string }> {
    if (!/^[a-f0-9]{64}$/u.test(sha256)) return identityMismatch();
    const rootPath = resolveArchiveRoot(admission);
    return { rootPath, path: join(rootPath, `${sha256}.tar`) };
}

function resolveArchiveRoot(admission: ArchivePlacement): string {
    resolveDeploymentSourcePathForHost(admission);
    return join(admission.deploymentRoot, admission.environmentInstanceId, archiveDirectory(admission),
        admission.restorationForDeploymentId ?? admission.deploymentId);
}

/** Invert only the canonical archive layout to supply a routing hint. This is
 * NOT admission: Home proves the selected receipt's immutable lineage, then
 * the holder verifies these ids against its own configured native root. */
export function readOwnServerImageArchiveOriginHint(archive: Pick<OwnServerDeploymentImageArchiveV1, 'holder' | 'sha256'>): Readonly<{
    environmentId: string; deploymentId: string;
}> {
    const platform = isFilesystemPathAbsolute(archive.holder.rootPath, 'win32')
        && !isFilesystemPathAbsolute(archive.holder.rootPath, 'linux') ? 'win32' : 'linux';
    if (!isFilesystemPathAbsolute(archive.holder.rootPath, platform) || !isFilesystemPathAbsolute(archive.holder.path, platform)
        || !/^[a-f0-9]{64}$/u.test(archive.sha256)) return custodyRequired();
    const api = platform === 'win32' ? win32 : posix;
    const root = normalizeFilesystemPathForPolicy(archive.holder.rootPath, platform);
    const deploymentId = api.basename(root);
    const archivesRoot = api.dirname(root);
    const environmentRoot = api.dirname(archivesRoot);
    const environmentInstanceId = api.basename(environmentRoot);
    const deploymentRoot = api.dirname(environmentRoot);
    // Reuse the canonical identity-segment validation without interpreting the
    // remote holder's drive or home directory as this receiver's filesystem.
    try { resolveDeploymentSourcePathForHost({ deploymentRoot, environmentInstanceId, deploymentId }); }
    catch { return custodyRequired(); }
    const environmentId = readOwnServerDeploymentEnvironmentIdForHost(archive.holder.serverId, environmentInstanceId);
    if (environmentId === null) return custodyRequired();
    if (api.basename(archivesRoot) !== 'image-archives'
        || filesystemPathComparisonKey(api.join(root, `${archive.sha256}.tar`), platform)
            !== filesystemPathComparisonKey(archive.holder.path, platform)) return custodyRequired();
    return { environmentId, deploymentId };
}

/** Observe the cleanup-owned staging filesystem even before its operation directory exists. */
export async function readOwnServerImageStagingFreeBytesForHost(admission: ArchivePlacement): Promise<number | null> {
    const capacity = await readStoragePathCapacity(resolveArchiveRoot(admission), { readVolumes: () => [], allowMissingPath: true });
    return capacity.status === 'known' ? capacity.freeBytes : null;
}

async function verifyArchiveRoot(admission: ArchivePlacement, sha256: string) {
    if (!/^[a-f0-9]{64}$/u.test(sha256)) return identityMismatch();
    const rootPath = await verifyArchiveDirectory(admission);
    return { rootPath, path: join(rootPath, `${sha256}.tar`) };
}

async function verifyArchiveDirectory(admission: ArchivePlacement, locate = resolveArchiveRoot): Promise<string> {
    const target = locate(admission);
    // The configured root can be operator-owned symlink; descendants cannot
    // redirect receipt adoption, transfer or retirement into another filesystem tree.
    const physical = locate({ ...admission, deploymentRoot: await realpath(admission.deploymentRoot) });
    if (filesystemPathComparisonKey(await realpath(target)) !== filesystemPathComparisonKey(physical)) return custodyRequired();
    return physical;
}

async function createArchiveRoot(admission: ArchivePlacement, assertCurrent: () => Promise<void>) {
    await assertCurrent();
    await mkdir(admission.deploymentRoot, { recursive: true, mode: 0o700 });
    let parent = await realpath(admission.deploymentRoot);
    for (const segment of [admission.environmentInstanceId, archiveDirectory(admission), admission.restorationForDeploymentId ?? admission.deploymentId]) {
        const next = join(parent, segment);
        await assertCurrent();
        try { await mkdir(next, { mode: 0o700 }); }
        catch (error) {
            if (!(error !== null && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error;
        }
        if (!(await lstat(next)).isDirectory()) return custodyRequired();
        parent = next;
    }
}

/** Receiving copy and builder adoption prepare only their current receipt's
 * canonical directory. The existing transfer owner still owns the bytes. */
export async function prepareOwnServerImageArchiveDestinationForHost(input: Readonly<{
    admission: ArchivePlacement;
    sha256: string;
    destination: Readonly<{ rootPath: string; path: string }>;
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
}>): Promise<Readonly<{ rootPath: string; path: string }>> {
    const target = resolveOwnServerImageArchivePathForHost(input.admission, input.sha256);
    if (filesystemPathComparisonKey(target.rootPath) !== filesystemPathComparisonKey(input.destination.rootPath)
        || filesystemPathComparisonKey(target.path) !== filesystemPathComparisonKey(input.destination.path)) return custodyRequired();
    const assertCurrent = async () => {
        input.signal.throwIfAborted();
        await input.assertCurrent();
        input.signal.throwIfAborted();
    };
    await createArchiveRoot(input.admission, assertCurrent);
    await verifyArchiveRoot(input.admission, input.sha256);
    await assertCurrent();
    return target;
}

/** Dispose only the exact filesystem object in a verified deployment archive root. */
export async function captureOwnServerImageArchiveDisposal(admission: ArchivePlacement, sha256: string,
    assertCurrent?: () => Promise<void>,
): Promise<() => Promise<void>> {
    const physical = await verifyArchiveRoot(admission, sha256);
    const identity = await readStoragePathIdentity(physical.path);
    if (identity.kind !== 'file') return custodyRequired();
    return async () => {
        await removeStoragePath(physical.path, { allowedRoot: physical.rootPath, expectedIdentity: identity,
            async beforeEffect() {
                await assertCurrent?.();
                const current = await verifyArchiveRoot(admission, sha256);
                if (filesystemPathComparisonKey(current.path)
                    !== filesystemPathComparisonKey(physical.path)) return custodyRequired();
            },
        });
    };
}

/** A settled retention pass has already selected this archive for this native holder. */
export async function retireOwnServerImageArchiveForHost(input: Readonly<{
    deploymentRoot: string; environmentInstanceId: string; environmentId: string;
    archive: OwnServerDeploymentImageArchiveV1; assertCurrent(): Promise<void>;
}>): Promise<void> {
    const { archive } = input;
    const origin = readOwnServerImageArchiveOriginHint(archive);
    if (origin.environmentId !== input.environmentId) return custodyRequired();
    const placement = { deploymentRoot: input.deploymentRoot, environmentInstanceId: input.environmentInstanceId,
        deploymentId: origin.deploymentId };
    const target = resolveOwnServerImageArchivePathForHost(placement, archive.sha256);
    if (filesystemPathComparisonKey(target.rootPath) !== filesystemPathComparisonKey(archive.holder.rootPath)
        || filesystemPathComparisonKey(target.path) !== filesystemPathComparisonKey(archive.holder.path)) return custodyRequired();
    await input.assertCurrent();
    const dispose = await captureOwnServerImageArchiveDisposal(placement, archive.sha256, input.assertCurrent);
    await dispose();
}

function isAbsent(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

/** Environment Delete owns the entire private candidate archive directory.
 * Copies from cancelled reviews may have no receipt at all. */
export async function retireOwnServerFolderSnapshotsForHost(input: Readonly<{
    deploymentRoot: string; environmentInstanceId: string; deploymentId: string;
    assertCurrent(): Promise<void>;
}>): Promise<'image_archive_removal_failed' | null> {
    const placement = { ...input, candidateFolder: true as const };
    const locate = (admission: ArchivePlacement) => dirname(resolveArchiveRoot(admission));
    try {
        await input.assertCurrent();
        const root = await verifyArchiveDirectory(placement, locate);
        const identity = await readStoragePathIdentity(root);
        if (identity.kind !== 'directory') return custodyRequired();
        await removeStoragePath(root, { allowedRoot: dirname(root), expectedIdentity: identity,
            async beforeEffect() {
                await input.assertCurrent();
                const current = await verifyArchiveDirectory(placement, locate);
                if (filesystemPathComparisonKey(current) !== filesystemPathComparisonKey(root)) return custodyRequired();
            },
        });
        return null;
    } catch (error) {
        return isAbsent(error) ? null : 'image_archive_removal_failed';
    }
}

/** Environment Delete: the retention owner selected these origins of the removed Environment.
 * Their canonical archive roots on this installation hold exactly the archives this member
 * recorded as holder; each file is retired through the same exact-object disposal. */
export async function retireOwnServerImageArchiveOriginsForHost(input: Readonly<{
    deploymentRoot: string; environmentInstanceId: string; deploymentIds: readonly string[];
    assertCurrent(): Promise<void>;
}>): Promise<'image_archive_removal_failed' | null> {
    let failed = false;
    for (const deploymentId of input.deploymentIds) {
        const placement = { deploymentRoot: input.deploymentRoot, environmentInstanceId: input.environmentInstanceId, deploymentId };
        try {
            await input.assertCurrent();
            const root = await verifyArchiveDirectory(placement);
            for (const file of await readdir(root, { withFileTypes: true })) {
                const match = /^([a-f0-9]{64})\.tar$/u.exec(file.name);
                if (!file.isFile() || !match) continue;
                try { await (await captureOwnServerImageArchiveDisposal(placement, match[1]!, input.assertCurrent))(); }
                catch (error) { if (!isAbsent(error)) failed = true; }
            }
        } catch (error) {
            if (!isAbsent(error)) failed = true;
        }
    }
    return failed ? 'image_archive_removal_failed' : null;
}

type OwnServerImageArchiveLocation = Readonly<{
    deploymentRoot: string;
    serverId: string;
    environmentId: string;
    selectedDeploymentId: string;
    candidateFolder?: true;
    source: Readonly<{ rootPath: string; path: string }>;
}>;

/** Prove that the path is the canonical file owned by the selected receipt. */
export async function resolveOwnServerImageArchiveForHost(input: OwnServerImageArchiveLocation, expectedSha256?: string) {
    const match = /^([a-f0-9]{64})\.tar$/u.exec(basename(input.source.path));
    if (!match || !isFilesystemPathAbsolute(input.source.rootPath) || !isFilesystemPathAbsolute(input.source.path)) return custodyRequired();
    const sha256 = match[1]!;
    const placement = { deploymentRoot: input.deploymentRoot,
        environmentInstanceId: resolveOwnServerDeploymentEnvironmentInstanceIdForHost(input.serverId, input.environmentId),
        deploymentId: input.selectedDeploymentId, candidateFolder: input.candidateFolder };
    const target = resolveOwnServerImageArchivePathForHost(placement, sha256);
    if (filesystemPathComparisonKey(target.rootPath) !== filesystemPathComparisonKey(input.source.rootPath)
        || filesystemPathComparisonKey(target.path) !== filesystemPathComparisonKey(input.source.path)
        || expectedSha256 !== undefined && expectedSha256 !== sha256) return custodyRequired();
    if (!(await lstat(target.path)).isFile()) return custodyRequired();
    const physical = await verifyArchiveRoot(placement, sha256);
    if (filesystemPathComparisonKey(await realpath(target.path)) !== filesystemPathComparisonKey(physical.path)) return custodyRequired();
    return { ...target, sha256 };
}

/** The holder proves the bytes before adoption or a confined transfer read. */
export async function verifyOwnServerImageArchiveForHost(input: OwnServerImageArchiveLocation & Readonly<{
    expected?: Readonly<{ sizeBytes: number; sha256: string }>;
    expectedSha256?: string;
    retainReadFile?: boolean;
}>): Promise<Readonly<{ rootPath: string; path: string; sizeBytes: number; sha256: string; readFile?: PreparedFilesystemReadFile }>> {
    const target = await resolveOwnServerImageArchiveForHost(input, input.expected?.sha256 ?? input.expectedSha256);
    if (!input.retainReadFile) {
        const actual = await readNativeComposeArchiveTransportIdentity(target.path);
        if (actual.sha256 !== target.sha256 || input.expected && actual.sizeBytes !== input.expected.sizeBytes) return identityMismatch();
        return { ...target, ...actual };
    }
    // The already-owned Linux confinement primitive pins every directory. The
    // resulting file descriptor, rather than this pathname, carries read custody.
    const handle = await withConfinedWorkspaceSyncParent({ rootPath: input.deploymentRoot,
        relativePath: relative(input.deploymentRoot, target.path),
        run: parent => open(join(parent.parentHandlePath, parent.finalName), constants.O_RDONLY | constants.O_NOFOLLOW) });
    try {
        const before = await handle.stat();
        if (!before.isFile()) return custodyRequired();
        const hash = createHash('sha256');
        const chunk = Buffer.allocUnsafe(64 * 1024);
        let sizeBytes = 0;
        while (true) {
            const { bytesRead } = await handle.read(chunk, 0, chunk.length, sizeBytes);
            if (bytesRead === 0) break;
            hash.update(chunk.subarray(0, bytesRead));
            sizeBytes += bytesRead;
        }
        const after = await handle.stat();
        const sha256 = hash.digest('hex');
        if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
            || before.mtimeMs !== after.mtimeMs || before.mode !== after.mode || sizeBytes !== after.size
            || sha256 !== target.sha256 || input.expected && sizeBytes !== input.expected.sizeBytes) return identityMismatch();
        return { ...target, sizeBytes, sha256, readFile: { ...target, handle, sizeBytes, sha256 } };
    } catch (error) { await handle.close(); throw error; }
}

/** Adopt native exports before their invocation scratch is disposed. The receipt
 * remains the provenance owner; settled cleanup belongs to deployment retention. */
export async function adoptOwnServerImageArchives(input: Readonly<{
    archives: readonly NativeComposeImageArchive[];
    admission: ArchiveAdmission;
    serverId: string;
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
}>): Promise<readonly OwnServerDeploymentImageArchiveV1[]> {
    const environmentId = readOwnServerDeploymentEnvironmentIdForHost(input.serverId, input.admission.environmentInstanceId);
    if (environmentId === null) return custodyRequired();
    const adopted: OwnServerDeploymentImageArchiveV1[] = [];
    for (const archive of input.archives) {
        input.signal.throwIfAborted();
        await input.assertCurrent();
        const actual = await readNativeComposeArchiveTransportIdentity(archive.path);
        if (actual.sizeBytes !== archive.sizeBytes || actual.sha256 !== archive.sha256) return identityMismatch();
        await verifyNativeComposeImageArchive(archive.path, archive.image);
        const target = resolveOwnServerImageArchivePathForHost(input.admission, archive.sha256);
        await prepareOwnServerImageArchiveDestinationForHost({ admission: input.admission, sha256: archive.sha256,
            destination: target, signal: input.signal, assertCurrent: input.assertCurrent });
        try { await copyFile(archive.path, target.path, constants.COPYFILE_EXCL); }
        catch (error) {
            if (!(error !== null && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error;
        }
        await verifyOwnServerImageArchiveForHost({ deploymentRoot: input.admission.deploymentRoot,
            serverId: input.serverId, environmentId,
            selectedDeploymentId: input.admission.restorationForDeploymentId ?? input.admission.deploymentId,
            source: target, expected: { sizeBytes: archive.sizeBytes, sha256: archive.sha256 } });
        await chmod(target.path, 0o600);
        await input.assertCurrent();
        input.signal.throwIfAborted();
        adopted.push({ image: archive.image, sizeBytes: archive.sizeBytes, sha256: archive.sha256,
            holder: { serverId: input.serverId, machineId: input.admission.machineId,
                installationId: input.admission.installationId, ...target } });
    }
    return adopted;
}
