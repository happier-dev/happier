import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/cli-common/tempDirs';
import { captureWorkspaceSyncEntryAtRoot } from '@/workspaces/sync/workspaceSyncConflicts';
import { observeWorkspaceSyncEntryAtRoot } from '@/workspaces/sync/workspaceSyncFileRead';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentSourceIntentV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { MachineWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { WorkspaceManifestEntry } from '@happier-dev/protocol/workspaces/manifestSchema';
import type { Ignore } from 'ignore';
import createGitIgnore from 'ignore';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { isIgnorableWorkspaceExportAccessError, listWorkspaceExportFallbackEntries } from '@/scm/workspace/workspaceExportFallbackEntries';
import { resolveWorkspaceReplicationSourceInputsWithScmWorkspace } from '@/scm/workspace/workspaceTransferResolution';
import {
    buildScmWorkspaceIntegrationWorkspaceExportArtifactsWithBlobProviderFromTransferEntries,
    type ScmWorkspaceIntegrationWorkspaceExportTransferEntry,
} from '@/scm/workspace/workspaceExportArtifacts';

type FolderSource = Extract<DeploymentSourceIntentV1, { kind: 'folder' }>;
type FolderSelection = Pick<FolderSource, 'kind' | 'workspaceId' | 'includeEnvFiles' | 'compose'>;
type ExclusionReason = NonNullable<FolderSource['exclusionReasons']>[number]['reason'];

const refuseSource = (): never => {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_source_unavailable', error: 'deployment_source_unavailable' });
};

function isWithin(root: string, path: string): boolean {
    const suffix = relative(root, path);
    return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`);
}

const CAPTURE_CONCURRENCY = 16;

async function mapWithBoundedConcurrency<T, R>(
    items: readonly T[],
    limit: number,
    worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
    if (items.length === 0) return [];
    const results = new Array<R>(items.length);
    let cursor = 0;
    let failed = false;
    const workerCount = Math.min(limit, items.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        while (!failed) {
            const index = cursor++;
            if (index >= items.length) return;
            try {
                results[index] = await worker(items[index]!, index);
            } catch (error) {
                failed = true;
                throw error;
            }
        }
    }));
    return results;
}

/** The Deployment boundary is the one owner of the files covered by a folder review. */
export async function captureDeploymentFolderSourceForHost(input: Readonly<{
    workspace: MachineWorkspaceRefV1;
    selection: FolderSelection;
    signal?: AbortSignal;
}>) {
    const source = currentWorkspaceSource();
    const root = await source.realpath(input.workspace.rootPath);
    const { entries, excludedPaths, selectionSource, unsupportedFilePaths } = await resolveWorkspaceReplicationSourceInputsWithScmWorkspace({
        sourcePath: root,
        workspaceTransfer: { contentOnly: true, includeIgnoredMode: 'exclude', ignoredIncludeGlobs: [] },
    });
    const unsupported = new Set(unsupportedFilePaths);
    const reasons = new Map<string, ExclusionReason>((excludedPaths ?? []).map(path => [path, 'gitIgnore']));
    const captureDirectory = createHappierTempDir({ purpose: 'deployment-folder-source' });
    const dispose = () => removeHappierTempDirAsync(captureDirectory);
    let nextEntry = 0;
    const assertCurrentAuthority = async () => { input.signal?.throwIfAborted(); };
    const acquire = async (relativePath: string, include: (entry: Awaited<ReturnType<typeof observeWorkspaceSyncEntryAtRoot>>) => boolean) => {
        input.signal?.throwIfAborted();
        const expected = await observeWorkspaceSyncEntryAtRoot({ rootPath: root, relativePath, assertCurrentAuthority });
        if (!include(expected)) return { expectation: expected, materialPath: null };
        return await captureWorkspaceSyncEntryAtRoot({ rootPath: root, relativePath, expected, assertCurrentAuthority,
            captureDirectory, operationId: String(nextEntry++) });
    };
    const readRules = async (absolutePath: string) => {
        const relativePath = relative(root, absolutePath).split(sep).join('/');
        const acquired = await acquire(relativePath, entry => entry.kind === 'file');
        if (acquired.expectation.kind === 'missing') return undefined;
        if (!acquired.materialPath) return refuseSource();
        return await readFile(acquired.materialPath, 'utf8');
    };
    try {
        const gitRules = new Map<string, Ignore | null>();
        const ignoredDirectories = new Map<string, boolean>();
        const gitIgnored = async (segments: readonly string[], directory: boolean): Promise<boolean> => {
            const name = segments.join('/');
            const parents = segments.slice(0, -1);
            const known = directory ? ignoredDirectories.get(name) : undefined;
            if (known !== undefined) return known;
            if (parents.length && await gitIgnored(parents, true)) return true;
            let ignored = false;
            for (let index = 0; index < segments.length; index++) {
                const folder = segments.slice(0, index).join('/');
                let rules = gitRules.get(folder);
                if (rules === undefined) {
                    const contents = await readRules(join(root, folder, '.gitignore'));
                    rules = contents === undefined ? null : createGitIgnore({ ignorecase: false }).add(contents);
                    gitRules.set(folder, rules);
                }
                const outcome = rules?.test(segments.slice(index).join('/') + (directory ? '/' : ''));
                if (outcome?.ignored) ignored = true;
                else if (outcome?.unignored) ignored = false;
            }
            if (directory) ignoredDirectories.set(name, ignored);
            return ignored;
        };
        if (selectionSource === 'scm') {
            // Git does not enumerate untracked special files. List only diagnostic
            // candidates here; the SCM selection still owns the files we send.
            const trackedParentDirs = new Set<string>();
            for (const entry of entries) {
                const parts = entry.relativePath.split('/');
                for (let index = 1; index < parts.length; index++) {
                    trackedParentDirs.add(parts.slice(0, index).join('/'));
                }
            }
            const { unsupportedFilePaths: candidates } = await listWorkspaceExportFallbackEntries({
                root,
                readDirectory: async directory => {
                    input.signal?.throwIfAborted();
                    if (relative(directory, await source.realpath(directory)) !== '') return [];
                    const dirEntries = (await source.readdir(directory)).filter(entry => entry.name.toLowerCase() !== '.git'
                        && !entry.isFile() && !entry.isSymbolicLink());
                    const relDir = relative(root, directory).split(sep).join('/');
                    const kept: typeof dirEntries = [];
                    for (const entry of dirEntries) {
                        if (entry.isDirectory()) {
                            const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
                            if (!trackedParentDirs.has(childRel) && await gitIgnored(childRel.split('/'), true)) continue;
                        }
                        kept.push(entry);
                    }
                    return kept;
                },
            });
            await mapWithBoundedConcurrency(candidates, CAPTURE_CONCURRENCY, async (relativePath) => {
                input.signal?.throwIfAborted();
                const candidate = join(root, relativePath);
                try {
                    if (relative(candidate, await source.realpath(candidate)) === '') unsupported.add(relativePath);
                } catch (error) {
                    if (!isIgnorableWorkspaceExportAccessError(error)) throw error;
                }
            });
        }
        const toCapture: Array<{ relativePath: string; segments: string[] }> = [];
        for (const entry of entries) {
            input.signal?.throwIfAborted();
            if (unsupported.has(entry.relativePath)) continue;
            const segments = entry.relativePath.split('/');
            if (segments.some(name => name.toLowerCase() === '.git')) {
                reasons.set(entry.relativePath, 'repositoryMetadata');
                continue;
            }
            const envFile = input.selection.includeEnvFiles !== true && segments.some(name => name.toLowerCase().startsWith('.env'));
            const ignored = envFile || (selectionSource === 'filesystem' && await gitIgnored(segments, false));
            if (ignored) {
                reasons.set(entry.relativePath, envFile ? 'env' : 'gitIgnore');
                continue;
            }
            toCapture.push({ relativePath: entry.relativePath, segments });
        }
        const capturedEntries = await mapWithBoundedConcurrency(toCapture, CAPTURE_CONCURRENCY, async ({ relativePath, segments }) => {
            const physicalParent = dirname(join(root, ...segments));
            const acquired = await acquire(relativePath, expected => {
                if (expected.kind === 'file') return true;
                if (expected.kind !== 'symlink') return false;
                const target = expected.target;
                const parts = target.split('/');
                const firstChild = parts.findIndex(part => part !== '..' && part !== '.');
                // Only leading parent steps are portable: a later ".." can traverse an
                // admitted symlink first and reach a different parent on the build host.
                if (target.trim() !== target || isAbsolute(target) || win32.parse(target).root
                    || target.includes('\\') || (firstChild >= 0 && parts.slice(firstChild).includes('..'))
                    || !isWithin(root, resolve(physicalParent, target))) {
                    reasons.set(relativePath, 'symlink');
                    return false;
                }
                return true;
            });
            // Git selects index paths too. A tracked file deleted from the working tree has no bytes to stage.
            return acquired.materialPath ? { relativePath, sourcePath: acquired.materialPath } : null;
        });
        const retained: ScmWorkspaceIntegrationWorkspaceExportTransferEntry[] = capturedEntries.filter(
            (entry): entry is ScmWorkspaceIntegrationWorkspaceExportTransferEntry => entry !== null,
        );
        input.signal?.throwIfAborted();
        const captured = await buildScmWorkspaceIntegrationWorkspaceExportArtifactsWithBlobProviderFromTransferEntries({ entries: retained });
        const manifest = captured.workspaceExportArtifacts.manifest;
        const manifestFingerprint = manifest.fingerprint!;
        let fileCount = 0;
        let totalBytes = 0;
        for (const entry of manifest.entries) {
            if (entry.kind === 'directory') continue;
            fileCount++;
            totalBytes += entry.kind === 'file' ? entry.sizeBytes : Buffer.byteLength(entry.target);
        }
        const excluded = [...new Set([...reasons.keys(), ...unsupported])].sort();
        const exclusionReasons = excluded.flatMap(path => {
            const reason = reasons.get(path);
            return unsupported.has(path) || reason === undefined ? [] : [{ path, reason }];
        });
        return { captured: { ...captured, dispose }, sourceIntent: { ...input.selection, manifestFingerprint, fileCount, totalBytes,
            excludedPaths: excluded,
            ...(exclusionReasons.length ? { exclusionReasons } : {}),
            ...(unsupported.size ? { unsupportedFilePaths: [...unsupported].sort() } : {}) } satisfies FolderSource };
    } catch (error) {
        await dispose();
        throw error;
    }
}

/** Recovery exports only the previous deployment's admitted manifest. */
export async function captureRetainedDeploymentFolderForHost(input: Readonly<{
    rootPath: string;
    manifest: readonly WorkspaceManifestEntry[];
    manifestFingerprint: string;
    assertCurrentAuthority(): Promise<void>;
}>) {
    const captureDirectory = createHappierTempDir({ purpose: 'deployment-folder-source' });
    const dispose = () => removeHappierTempDirAsync(captureDirectory);
    try {
        const fileEntries = input.manifest.filter(entry => entry.kind !== 'directory');
        const entries = await mapWithBoundedConcurrency(fileEntries, CAPTURE_CONCURRENCY, async ({ kind, relativePath }, index) => {
            const expected = await observeWorkspaceSyncEntryAtRoot({ ...input, relativePath });
            if (expected.kind !== kind) return refuseSource();
            const { materialPath } = await captureWorkspaceSyncEntryAtRoot({ ...input, relativePath, expected,
                captureDirectory, operationId: String(index) });
            if (!materialPath) return refuseSource();
            return { relativePath, sourcePath: materialPath } satisfies ScmWorkspaceIntegrationWorkspaceExportTransferEntry;
        });
        const captured = await buildScmWorkspaceIntegrationWorkspaceExportArtifactsWithBlobProviderFromTransferEntries({ entries });
        if (captured.workspaceExportArtifacts.manifest.fingerprint !== input.manifestFingerprint) {
            await captured.blobProvider.dispose?.();
            return refuseSource();
        }
        return { ...captured, dispose };
    } catch (error) {
        await dispose();
        throw error;
    }
}
