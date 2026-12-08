import type { WorkspaceManifest } from '@happier-dev/protocol';
import type { ScmBackendRegistry } from '@/scm/registry';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';

import { hashWorkspaceFile } from '../workspaceExportPackaging/hashWorkspaceFile';
import type { WorkspaceStagingRoot } from './createWorkspaceStagingRoot';
import { stageWorkspaceDirectory, type StagedWorkspaceDirectory } from './stageWorkspaceDirectory';
import { materializeStagedWorkspaceFileEntry } from './stageWorkspaceFileEntry';
import { stageWorkspaceFileBlobFromFile, type StagedWorkspaceFileBlob } from './stageWorkspaceFileBlob';
import { stageWorkspaceSymlink, type StagedWorkspaceSymlink } from './stageWorkspaceSymlink';
import { verifyStagedWorkspace, type VerifyStagedWorkspaceResult } from './verifyStagedWorkspace';

const STAGE_CONCURRENCY = 16;

type WorkspaceFileManifestEntry = Extract<WorkspaceManifest['entries'][number], { kind: 'file' }>;
type WorkspaceDirectoryManifestEntry = Extract<WorkspaceManifest['entries'][number], { kind: 'directory' }>;
type WorkspaceSymlinkManifestEntry = Extract<WorkspaceManifest['entries'][number], { kind: 'symlink' }>;

export type StageWorkspaceEntriesResult = Readonly<{
    stagedDirectories: readonly StagedWorkspaceDirectory[];
    stagedSymlinks: readonly StagedWorkspaceSymlink[];
    stagedBlobs: readonly StagedWorkspaceFileBlob[];
    verification: VerifyStagedWorkspaceResult;
}>;

export type WorkspaceExportBlobProvider = Readonly<{
    getBlobFilePath: (digest: string) => string | null | undefined;
    disposeBlobFilePath?: (digest: string) => Promise<void> | void;
    dispose?: () => Promise<void> | void;
}>;

export async function stageWorkspaceEntries(params: Readonly<{
    stagingRoot: WorkspaceStagingRoot;
    expectedManifest: WorkspaceManifest;
    blobProvider?: WorkspaceExportBlobProvider;
    scmRegistry?: ScmBackendRegistry;
    assertCanContinue?: () => Promise<void>;
}>): Promise<StageWorkspaceEntriesResult> {
    const fileEntries = params.expectedManifest.entries.filter(
        (entry): entry is WorkspaceFileManifestEntry => entry.kind === 'file',
    );
    const directoryEntries = params.expectedManifest.entries.filter(
        (entry): entry is WorkspaceDirectoryManifestEntry => entry.kind === 'directory',
    );
    const symlinkEntries = params.expectedManifest.entries.filter(
        (entry): entry is WorkspaceSymlinkManifestEntry => entry.kind === 'symlink',
    );
    const uniqueBlobDigests = [...new Set(fileEntries.map((entry) => entry.digest))];
    const blobSourcePathsByDigest = resolveWorkspaceBlobSourcePaths({
        blobProvider: params.blobProvider,
        digests: uniqueBlobDigests,
    });

    // Stage and hash-verify each unique content blob once (deduplicated across duplicate digests),
    // while keeping `assertCanContinue` called once per directory/file/symlink entry.
    const stagedBlobPromises = new Map<string, Promise<StagedWorkspaceFileBlob>>();
    const stagedBlobsByDigest = new Map<string, StagedWorkspaceFileBlob>();
    const ensureStagedBlob = (digest: string, relativePath: string): Promise<StagedWorkspaceFileBlob> => {
        const existing = stagedBlobPromises.get(digest);
        if (existing) return existing;
        const sourceFilePath = blobSourcePathsByDigest.get(digest);
        if (!sourceFilePath) {
            return Promise.reject(new Error(`Missing staged blob source for digest ${digest}`));
        }
        const promise = (async () => {
            const stagedBlob = await stageWorkspaceFileBlobFromFile({
                stagingRoot: params.stagingRoot,
                digest,
                sourceFilePath,
            });
            const actualDigest = await hashWorkspaceFile({ filePath: stagedBlob.filePath });
            if (actualDigest !== digest) {
                throw new Error(`Staged workspace file blob digest mismatch for ${relativePath}`);
            }
            stagedBlobsByDigest.set(stagedBlob.digest, stagedBlob);
            return stagedBlob;
        })();
        stagedBlobPromises.set(digest, promise);
        return promise;
    };

    const entryConcurrency = params.assertCanContinue ? 1 : STAGE_CONCURRENCY;
    const stagedDirectories = await mapWithConcurrency(
        directoryEntries,
        entryConcurrency,
        async (entry) => {
            await params.assertCanContinue?.();
            return await stageWorkspaceDirectory({
                stagingRoot: params.stagingRoot,
                relativePath: entry.relativePath,
            });
        },
    );

    await mapWithConcurrency(
        fileEntries,
        entryConcurrency,
        async (entry) => {
            await params.assertCanContinue?.();
            const stagedBlob = await ensureStagedBlob(entry.digest, entry.relativePath);
            await materializeStagedWorkspaceFileEntry({
                stagingRoot: params.stagingRoot,
                relativePath: entry.relativePath,
                digest: entry.digest,
                executable: entry.executable,
                stagedBlob,
                verifiedBlobDigest: true,
            });
        },
    );
    const stagedBlobs = [...stagedBlobsByDigest.values()];

    // Links cannot redirect regular-file writes during materialization.
    const stagedSymlinks = await mapWithConcurrency(
        symlinkEntries,
        entryConcurrency,
        async (entry) => {
            await params.assertCanContinue?.();
            return await stageWorkspaceSymlink({
                stagingRoot: params.stagingRoot,
                relativePath: entry.relativePath,
                target: entry.target,
            });
        },
    );

    const verification = await verifyStagedWorkspace({
        workspaceDirectory: params.stagingRoot.workspaceDirectory,
        blobsDirectory: params.stagingRoot.blobsDirectory,
        expectedManifest: params.expectedManifest,
        expectedBlobDigests: uniqueBlobDigests,
        scmRegistry: params.scmRegistry,
    });

    return {
        stagedDirectories,
        stagedSymlinks,
        stagedBlobs,
        verification,
    };
}

function resolveWorkspaceBlobSourcePaths(params: Readonly<{
    blobProvider?: WorkspaceExportBlobProvider;
    digests: readonly string[];
}>): ReadonlyMap<string, string> {
    if (!params.blobProvider) {
        throw new Error('Workspace staging requires a file-backed blobProvider');
    }

    const blobSourcePaths = new Map<string, string>();

    for (const digest of params.digests) {
        const blobFilePath = params.blobProvider.getBlobFilePath(digest);
        if (blobFilePath !== undefined && blobFilePath !== null) {
            blobSourcePaths.set(digest, blobFilePath);
            continue;
        }
        throw new Error(`Missing staged blob file for digest ${digest}`);
    }

    return blobSourcePaths;
}
