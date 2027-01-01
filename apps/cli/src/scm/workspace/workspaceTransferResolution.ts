import { logger } from '@/ui/logger';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { join, posix, resolve } from 'node:path';
import createGitIgnore from 'ignore';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { WORKSPACE_FILE_UNSUPPORTED } from '@happier-dev/protocol/workspaces/manifestSchema';

import { runWithScmBackendRegistryLease } from '../scmBackendCatalog';
import type { ScmBackendRegistry } from '../registry';
import { resolveScmSelection, resolveScmSelectionOutcome } from '../resolveScmSelection';
import {
    createScmWorkspaceIntegrationPortableWorkspacePathRequest,
    type ScmWorkspaceIntegrationPortableWorkspacePathClassification,
} from './portableWorkspacePath';
import {
    createScmWorkspaceIntegrationWorkspaceExportArtifacts,
    type ScmWorkspaceIntegrationWorkspaceExportArtifacts,
} from './workspaceExportArtifacts';
import type { WorkspaceExportBlobProvider } from './workspaceExportStaging/stageWorkspaceEntries';
import { buildWorkspaceExportArtifactsWithSourcePathBlobProviderFromTransferEntries } from './workspaceExportPackaging/artifacts/fromTransferEntries';
import {
    isIgnorableWorkspaceExportAccessError,
    listWorkspaceExportFallbackEntries,
} from './workspaceExportFallbackEntries';
import {
    DEFAULT_WORKSPACE_MANIFEST_SAFE_FILTER_POLICY,
    resolveWorkspaceManifestSafeFilterPolicyFromEntries,
    type WorkspaceManifestSafeFilterPolicy,
} from './workspaceExportPackaging/workspaceManifestSafeFilterPolicy';
import {
    createScmWorkspaceIntegrationWorkspaceTransferEntry,
    createScmWorkspaceIntegrationWorkspaceTransferRequest,
    createScmWorkspaceIntegrationWorkspaceTransferResult,
    type ScmWorkspaceIntegrationWorkspaceTransferEntry,
    type ScmWorkspaceIntegrationWorkspaceTransferRequestInput,
    type ScmWorkspaceIntegrationWorkspaceTransferRequest,
    type ScmWorkspaceIntegrationWorkspaceTransferMetadata,
    type ScmWorkspaceIntegrationWorkspaceTransferResult,
} from './workspaceTransfer';
import { buildNonPortableWorkspacePathError, WorkspaceTransferSourcePathError, WorkspaceTransferUnsupportedPathError } from './workspaceTransferErrors';
import { getPathRemainderWithinBase } from '@/session/handoff/paths/sessionHandoffPathNormalization';
import { isAdministrativeWorkspacePathWithScmWorkspace } from './workspacePortability';
import { normalizeWorkspacePath } from './workspaceExportPackaging/normalizeWorkspacePath';

export { buildNonPortableWorkspacePathError } from './workspaceTransferErrors';

export type ScmWorkspaceIntegrationWorkspaceReplicationSourceInputs = Readonly<{
    selectionSource: 'scm' | 'filesystem';
    entries: readonly ScmWorkspaceIntegrationWorkspaceTransferEntry[];
    excludedPaths?: readonly string[];
    unsupportedFilePaths?: readonly string[];
    skippedUnreadableEntries?: boolean;
    emptyAfterUnreadableSkips?: true;
    workspaceIntegrationMetadata: ScmWorkspaceIntegrationWorkspaceTransferMetadata | null;
    safeFilterPolicy: WorkspaceManifestSafeFilterPolicy;
    isNestedRepoSourcePath: boolean;
}>;

export type ScmWorkspaceTransferRoot = Readonly<{
    repositoryRoot: string;
    sessionRelativeCwd: string;
    repositoryIdentityPath?: string;
}>;

/**
 * Resolves the exact SCM worktree root that owns a finite transfer. The
 * session cwd remains presentation/runtime state and is represented only as a
 * contained relative path; it never narrows the repository materialization.
 */
export async function resolveWorkspaceTransferRootWithScmWorkspace(input: Readonly<{
    sessionCwd: string;
    registry?: ScmBackendRegistry;
}>): Promise<ScmWorkspaceTransferRoot | null> {
    return await runWithScmBackendRegistryLease(input.registry, async (registry) => {
        const resolved = await resolveScmSelection({
            workingDirectory: input.sessionCwd,
            cwd: input.sessionCwd,
            registry,
        });
        if (!resolved?.context.detection.isRepo || !resolved.context.detection.rootPath) return null;
        const inspection = await resolved.selection.backend.workspaceIntegration?.inspectWorkspaceLocation?.({
            context: resolved.context,
        });
        if (inspection?.scmProvider !== 'git') return null;
        const [repositoryRoot, sessionCwd] = await Promise.all([
            currentWorkspaceSource().realpath(inspection.rootPath).catch(() => null),
            currentWorkspaceSource().realpath(input.sessionCwd).catch(() => null),
        ]);
        if (!repositoryRoot || !sessionCwd) {
            throw Object.assign(new Error('Git worktree root or session directory is unavailable'), {
                code: 'git_selection_unavailable',
            });
        }
        const sessionRelativeCwd = getPathRemainderWithinBase(sessionCwd, repositoryRoot);
        if (sessionRelativeCwd === null) {
            throw Object.assign(new Error('Git session directory escapes the selected worktree root'), {
                code: 'git_selection_unavailable',
            });
        }
        const repositoryIdentityPath = inspection.checkoutDiscovery?.find(entry => entry.kind === 'git_worktree')?.repositoryIdentityPath;
        return { repositoryRoot, sessionRelativeCwd, ...(repositoryIdentityPath ? { repositoryIdentityPath } : {}) };
    });
}

async function resolveWorkspaceTransferStateWithScmWorkspace(
    input: Readonly<{
        sourcePath: string;
        workspaceTransfer: ScmWorkspaceIntegrationWorkspaceTransferRequestInput;
        artifactDirectory?: string;
        registry: ScmBackendRegistry;
    }>,
): Promise<Readonly<{
    transfer: ScmWorkspaceIntegrationWorkspaceTransferResult | null;
    isNestedRepoSourcePath: boolean;
    registry: ScmBackendRegistry;
}>> {
    const registry = input.registry;
    const outcome = await resolveScmSelectionOutcome({
        workingDirectory: input.sourcePath,
        cwd: input.sourcePath,
        registry,
    });
    // An unavailable detector is not a plain-folder source. In particular an
    // ownership refusal must not publish raw Git administration as file content.
    if (outcome.kind === 'undetermined') throw outcome.error;
    if (outcome.kind === 'not_a_repository') {
        return {
            transfer: null,
            isNestedRepoSourcePath: false,
            registry,
        };
    }
    const resolved = outcome;

    const isNestedRepoSourcePath = await (async () => {
        const repoRootPath = resolved.context.detection.rootPath;
        if (!resolved.context.detection.isRepo || !repoRootPath) {
            return false;
        }

        const canonicalize = async (path: string): Promise<string> => {
            try {
                return await currentWorkspaceSource().realpath(path);
            } catch {
                return resolve(path);
            }
        };

        const [canonicalSourcePath, canonicalRepoRootPath] = await Promise.all([
            canonicalize(input.sourcePath),
            canonicalize(repoRootPath),
        ]);
        return canonicalSourcePath !== canonicalRepoRootPath;
    })();

    const workspaceIntegration = resolved.selection.backend.workspaceIntegration;
    const workspaceTransfer = createScmWorkspaceIntegrationWorkspaceTransferRequest(input.workspaceTransfer);
    const workspaceIntegrationInput = {
        context: resolved.context,
        workspaceTransfer,
        ...(input.artifactDirectory ? { artifactDirectory: input.artifactDirectory } : {}),
    };

    if (workspaceIntegration?.resolveWorkspaceTransfer) {
        const transfer = await workspaceIntegration.resolveWorkspaceTransfer(workspaceIntegrationInput).catch((error: unknown) => {
            if (isPluginError(error) && error.code === WORKSPACE_FILE_UNSUPPORTED) {
                const details = error.details;
                if (details && typeof details === 'object' && 'path' in details && typeof details.path === 'string') {
                    throw new WorkspaceTransferUnsupportedPathError(details.path, error.message);
                }
            }
            throw error;
        });
        return {
            transfer,
            isNestedRepoSourcePath,
            registry,
        };
    }

    if (workspaceTransfer.includeAllIgnored === true
        || (workspaceTransfer.extraIgnorePatterns?.length ?? 0) > 0) {
        throw Object.assign(
            new Error('The selected SCM backend cannot apply the workspace seed content policy atomically'),
            { code: 'git_selection_unavailable' },
        );
    }

    const [entries, metadata] = await Promise.all([
        workspaceIntegration?.resolveWorkspaceTransferEntries?.(workspaceIntegrationInput) ?? Promise.resolve(null),
        workspaceIntegration?.resolveWorkspaceTransferMetadata?.(workspaceIntegrationInput) ?? Promise.resolve(null),
    ]);
    if (!entries) {
        return {
            transfer: null,
            isNestedRepoSourcePath,
            registry,
        };
    }

    return {
        transfer: createScmWorkspaceIntegrationWorkspaceTransferResult({
            entries,
            metadata,
        }),
        isNestedRepoSourcePath,
        registry,
    };
}

function classifyPortableWorkspaceTransferEntryWithScmWorkspace(input: Readonly<{
    entry: ScmWorkspaceIntegrationWorkspaceTransferEntry;
    registry?: ScmBackendRegistry;
}>): ScmWorkspaceIntegrationPortableWorkspacePathClassification {
    const registry = input.registry;
    if (!registry) return 'unknown';
    const transferEntry = createScmWorkspaceIntegrationWorkspaceTransferEntry(input.entry);

    for (const backend of registry.listBackends()) {
        const transferEntryClassification = backend.workspaceIntegration?.classifyPortableWorkspaceTransferEntry?.(transferEntry);
        if (transferEntryClassification && transferEntryClassification !== 'unknown') {
            return transferEntryClassification;
        }

        const pathClassification = backend.workspaceIntegration?.classifyPortableWorkspacePath?.(
            createScmWorkspaceIntegrationPortableWorkspacePathRequest({
                relativePath: transferEntry.relativePath,
            }),
        );
        if (pathClassification && pathClassification !== 'unknown') {
            return pathClassification;
        }
    }

    return 'unknown';
}

export async function assertPortableWorkspaceTransferEntriesWithScmWorkspace(input: Readonly<{
    entries: readonly ScmWorkspaceIntegrationWorkspaceTransferEntry[];
    registry?: ScmBackendRegistry;
}>): Promise<void> {
    await runWithScmBackendRegistryLease(input.registry, async (registry) => {
        for (const entry of input.entries) {
            if (classifyPortableWorkspaceTransferEntryWithScmWorkspace({ entry, registry }) === 'non_portable') {
                throw buildNonPortableWorkspacePathError(entry.relativePath);
            }
        }
    });
}

export async function resolveWorkspaceTransferWithScmWorkspace(input: Readonly<{
    sourcePath: string;
    workspaceTransfer: ScmWorkspaceIntegrationWorkspaceTransferRequestInput;
    registry?: ScmBackendRegistry;
}>): Promise<ScmWorkspaceIntegrationWorkspaceTransferResult | null> {
    return runWithScmBackendRegistryLease(input.registry, async (registry) =>
        (await resolveWorkspaceTransferStateWithScmWorkspace({
            ...input,
            registry,
        })).transfer);
}

async function disposeWorkspaceTransferArtifacts(entries: readonly ScmWorkspaceIntegrationWorkspaceTransferEntry[]): Promise<void> {
    await Promise.all(entries.flatMap(entry => entry.disposeSource
        ? [Promise.resolve().then(entry.disposeSource).catch(() => logger.warn('[workspace] Workspace export artifact cleanup failed'))]
        : []));
}

function createSelectedNestedRepositoryCheck(input: Readonly<{
    sourcePath: string;
    registry?: ScmBackendRegistry;
}>) {
    let sourceRoot: Promise<ScmWorkspaceTransferRoot | null> | undefined;
    return async (entry: Pick<ScmWorkspaceIntegrationWorkspaceTransferEntry, 'relativePath' | 'sourcePath'>) => {
        // Embedded repositories have a trailing slash; indexed gitlinks are handled by SCM selection.
        if (!entry.relativePath.endsWith('/')) return;
        const nested = await resolveWorkspaceTransferRootWithScmWorkspace({
            sessionCwd: entry.sourcePath,
            registry: input.registry,
        });
        if (nested?.sessionRelativeCwd !== '') return;
        const source = await (sourceRoot ??= resolveWorkspaceTransferRootWithScmWorkspace({
            sessionCwd: input.sourcePath,
            registry: input.registry,
        }));
        if (!nested.repositoryIdentityPath || nested.repositoryIdentityPath !== source?.repositoryIdentityPath) {
            refuseNestedRepository(entry.relativePath.slice(0, -1));
        }
    };
}

/** A file sync that skips the portable export still needs its repository refusals. */
export async function assertSelectedWorkspaceRepositoriesPortable(input: Readonly<{
    sourcePath: string;
    workspaceTransfer: ScmWorkspaceIntegrationWorkspaceTransferRequestInput;
    registry?: ScmBackendRegistry;
}>): Promise<void> {
    await runWithScmBackendRegistryLease(input.registry, async (registry) => {
        const { transfer } = await resolveWorkspaceTransferStateWithScmWorkspace({ ...input, registry });
        const assertNestedRepository = createSelectedNestedRepositoryCheck({ ...input, registry });
        for (const entry of transfer?.entries ?? []) {
            if (!entry.relativePath.endsWith('/')) continue;
            const stats = await currentWorkspaceSource().lstat(entry.sourcePath).catch((error: unknown) => {
                if (isIgnorableWorkspaceExportAccessError(error)) return null;
                throw error;
            });
            if (stats?.isDirectory()) await assertNestedRepository(entry);
        }
    });
}

export async function buildWorkspaceExportArtifactsWithBlobProviderFromWorkspaceIntegration(input: Readonly<{
    activeServerDir: string;
    sourcePath: string;
    workspaceTransfer: ScmWorkspaceIntegrationWorkspaceTransferRequestInput;
    registry?: ScmBackendRegistry;
}>): Promise<Readonly<{
    workspaceExportArtifacts: ScmWorkspaceIntegrationWorkspaceExportArtifacts;
    blobProvider?: WorkspaceExportBlobProvider;
    emptyAfterUnreadableSkips: boolean;
}>> {
    const sourceInputs = await resolveWorkspaceReplicationSourceInputsWithScmWorkspace({
        ...input,
        ...(input.workspaceTransfer.contentOnly ? {} : { artifactDirectory: input.activeServerDir }),
    });
    let skippedUnreadableEntries = sourceInputs.skippedUnreadableEntries ?? false;
    const workspaceExportArtifacts = await buildWorkspaceExportArtifactsWithSourcePathBlobProviderFromTransferEntries({
        entries: sourceInputs.entries,
        shouldIgnoreAccessError: (error) => {
            if (!isIgnorableWorkspaceExportAccessError(error)) return false;
            skippedUnreadableEntries = true;
            return true;
        },
        onDirectory: !input.workspaceTransfer.contentOnly && sourceInputs.selectionSource === 'scm'
            ? createSelectedNestedRepositoryCheck(input)
            : undefined,
    }).catch(async (error: unknown) => {
        await disposeWorkspaceTransferArtifacts(sourceInputs.entries);
        throw error;
    });
    return {
        workspaceExportArtifacts: createScmWorkspaceIntegrationWorkspaceExportArtifacts({
            manifest: workspaceExportArtifacts.manifest,
            excludedPaths: sourceInputs.excludedPaths,
            workspaceIntegrationMetadata: input.workspaceTransfer.contentOnly ? null : sourceInputs.workspaceIntegrationMetadata,
        }),
        blobProvider: workspaceExportArtifacts.blobProvider,
        emptyAfterUnreadableSkips: sourceInputs.emptyAfterUnreadableSkips === true
            || (skippedUnreadableEntries && !workspaceExportArtifacts.hasProjectContent),
    };
}

function createWorkspaceTransferExclusionMatcher(transfer: ScmWorkspaceIntegrationWorkspaceTransferRequestInput) {
    const matcher = (patterns: readonly string[]) =>
        patterns.length > 0 ? createGitIgnore({ ignorecase: false }).add([...patterns]) : null;
    const excludes = matcher(transfer.extraIgnorePatterns ?? []);
    const includes = transfer.includeIgnoredMode === 'include_selected' ? matcher(transfer.ignoredIncludeGlobs) : null;
    // Explicit re-includes take precedence over both custom and SCM ignores.
    return (path: string, alreadyExcluded = false): boolean =>
        (alreadyExcluded || excludes?.ignores(path) === true) && includes?.ignores(path) !== true;
}

export async function resolveWorkspaceReplicationSourceInputsWithScmWorkspace(input: Readonly<{
    sourcePath: string;
    workspaceTransfer: ScmWorkspaceIntegrationWorkspaceTransferRequestInput;
    artifactDirectory?: string;
    registry?: ScmBackendRegistry;
}>): Promise<ScmWorkspaceIntegrationWorkspaceReplicationSourceInputs> {
    return runWithScmBackendRegistryLease(input.registry, async (registry) => {
        const resolved = await resolveWorkspaceTransferStateWithScmWorkspace({
            ...input,
            artifactDirectory: input.workspaceTransfer.contentOnly ? undefined : input.artifactDirectory,
            registry,
        });

        if (resolved.transfer && !(resolved.isNestedRepoSourcePath
            && resolved.transfer.entries.length === 0
            && resolved.transfer.excludedPaths === undefined)) {
            // Git spells separators as slashes. A backslash here is part of the name,
            // but manifest consumers interpret it as a separator.
            const unsupportedEntry = resolved.transfer.entries.find(entry => entry.relativePath.includes('\\'));
            if (unsupportedEntry) {
                await disposeWorkspaceTransferArtifacts(resolved.transfer.entries);
                const path = unsupportedEntry.relativePath;
                throw new WorkspaceTransferUnsupportedPathError(path, `${path} cannot be copied because its name contains a backslash.`);
            }
            const unsupportedFilePaths: string[] = [];
            const entries = await selectWorkspaceTransferContentEntries({
                entries: resolved.transfer.entries.map((entry) => createScmWorkspaceIntegrationWorkspaceTransferEntry(entry)),
                sourceRoot: input.sourcePath, contentOnly: input.workspaceTransfer.contentOnly, registry,
                unsupportedFilePaths,
            });
            await assertPortableWorkspaceTransferEntriesWithScmWorkspace({
                entries,
                registry: resolved.registry,
            });
            return {
                entries,
                selectionSource: 'scm',
                ...(resolved.transfer.excludedPaths ? {
                    // An ignored literal backslash name has no portable baseline path to preserve.
                    excludedPaths: resolved.transfer.excludedPaths.filter(path => !path.includes('\\')),
                } : {}),
                ...(resolved.transfer.emptyAfterUnreadableSkips ? { emptyAfterUnreadableSkips: true } : {}),
                ...(unsupportedFilePaths.length ? { unsupportedFilePaths } : {}),
                workspaceIntegrationMetadata: input.workspaceTransfer.contentOnly ? null : resolved.transfer.metadata ?? null,
                safeFilterPolicy: await resolveWorkspaceManifestSafeFilterPolicyFromEntries(entries, resolved.registry),
                isNestedRepoSourcePath: resolved.isNestedRepoSourcePath,
            };
        }

        const fallback = await listWorkspaceExportFallbackEntries({
            root: input.sourcePath,
            readDirectory: async (directory) => {
                try {
                    return await currentWorkspaceSource().readdir(directory);
                } catch (error) {
                    if (directory === input.sourcePath && isIgnorableWorkspaceExportAccessError(error)) {
                        throw new WorkspaceTransferSourcePathError({ sourcePath: directory, cause: error });
                    }
                    throw error;
                }
            },
        });
        const isExcluded = createWorkspaceTransferExclusionMatcher(input.workspaceTransfer);
        const excludedPaths: string[] = [...fallback.nonPortablePaths];
        let candidateEntries = fallback.entries;
        if (input.workspaceTransfer.extraIgnorePatterns?.length) {
            const kept: Array<typeof fallback.entries[number]> = [];
            for (const entry of fallback.entries) {
                if (isExcluded(entry.relativePath)) {
                    excludedPaths.push(entry.relativePath);
                } else {
                    kept.push(entry);
                }
            }
            candidateEntries = kept;
        }
        const unreadableDirectories = fallback.unreadableDirectoryPaths.filter(path => !isExcluded(`${path}/`));
        const skippedUnreadableEntries = unreadableDirectories.length > 0;
        if (skippedUnreadableEntries && input.workspaceTransfer.exclusionCandidates) {
            const unreadable = new Set(unreadableDirectories);
            excludedPaths.push(...unreadable);
            // Return compares the stage against these baseline paths. An
            // unreadable ancestor cannot establish that its contents were deleted.
            for (const candidate of input.workspaceTransfer.exclusionCandidates) {
                for (let parent = posix.dirname(candidate); parent !== '.' && parent !== '/'; parent = posix.dirname(parent)) {
                    if (!unreadable.has(parent)) continue;
                    excludedPaths.push(candidate);
                    break;
                }
            }
        }
        const entries = await selectWorkspaceTransferContentEntries({
            entries: candidateEntries,
            sourceRoot: input.sourcePath, contentOnly: input.workspaceTransfer.contentOnly, registry });
        return {
            entries,
            selectionSource: 'filesystem',
            ...(excludedPaths.length ? { excludedPaths } : {}),
            ...(fallback.unsupportedFilePaths.length || fallback.nonPortablePaths.length
                ? { unsupportedFilePaths: [...fallback.unsupportedFilePaths, ...fallback.nonPortablePaths] } : {}),
            ...(skippedUnreadableEntries ? { skippedUnreadableEntries: true } : {}),
            workspaceIntegrationMetadata: null,
            safeFilterPolicy: entries.length > 0
                ? await resolveWorkspaceManifestSafeFilterPolicyFromEntries(entries, resolved.registry)
                : DEFAULT_WORKSPACE_MANIFEST_SAFE_FILTER_POLICY,
            isNestedRepoSourcePath: resolved.isNestedRepoSourcePath,
        };
    });
}

/**
 * Whether a folder's transfer rules take in one path. A path that is not on disk (deleted there, or about to be
 * written) is answered by the same rules; the listing itself only names what exists.
 */
export async function isWorkspacePathSelectedForTransfer(input: Readonly<{
    sourcePath: string;
    path: string;
    workspaceTransfer: ScmWorkspaceIntegrationWorkspaceTransferRequestInput;
    registry?: ScmBackendRegistry;
}>): Promise<boolean> {
    return runWithScmBackendRegistryLease(input.registry, async (registry) => {
        const selected = await resolveWorkspaceReplicationSourceInputsWithScmWorkspace({
            sourcePath: input.sourcePath, registry,
            workspaceTransfer: { ...input.workspaceTransfer, exclusionCandidates: [input.path] },
        });
        if (selected.entries.some(entry => entry.relativePath === input.path)) return true;
        const exists = await currentWorkspaceSource().lstat(join(input.sourcePath, ...input.path.split('/'))).then(() => true, (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
            throw error;
        });
        if (exists || isAdministrativeWorkspacePathWithScmWorkspace({ relativePath: input.path, registry })) return false;
        return !createWorkspaceTransferExclusionMatcher(input.workspaceTransfer)(
            input.path, selected.excludedPaths?.includes(input.path),
        );
    });
}

async function selectWorkspaceTransferContentEntries(input: Readonly<{
    entries: readonly ScmWorkspaceIntegrationWorkspaceTransferEntry[];
    sourceRoot: string;
    contentOnly?: true;
    registry: ScmBackendRegistry;
    unsupportedFilePaths?: string[];
}>): Promise<readonly ScmWorkspaceIntegrationWorkspaceTransferEntry[]> {
    if (!input.contentOnly) return input.entries;
    const administrativeEntries = new Set(input.entries.filter(entry => isAdministrativeWorkspacePathWithScmWorkspace({
        relativePath: entry.relativePath, registry: input.registry,
    })));
    const nestedRoots = new Set<string>();
    for (const entry of administrativeEntries) {
        const parts = normalizeWorkspacePath(entry.relativePath).split('/');
        for (let index = 0; index < parts.length; index++) {
            if (!isAdministrativeWorkspacePathWithScmWorkspace({ relativePath: parts.slice(0, index + 1).join('/'), registry: input.registry })) continue;
            if (index > 0) nestedRoots.add(parts.slice(0, index).join('/'));
            break;
        }
    }
    for (const path of nestedRoots) {
        const sourcePath = join(input.sourceRoot, ...path.split('/'));
        if (await isExactGitWorkspaceRoot(sourcePath, input.registry)) refuseNestedRepository(path);
    }
    const entries = input.entries.filter(entry => !administrativeEntries.has(entry));
    const TRANSFER_CONTENT_LSTAT_CONCURRENCY = 32;
    const outcomes = await mapWithConcurrency(entries, TRANSFER_CONTENT_LSTAT_CONCURRENCY, async (entry) => {
        const stats = await currentWorkspaceSource().lstat(entry.sourcePath).catch(error => {
            if (isIgnorableWorkspaceExportAccessError(error)) return null;
            throw error;
        });
        if (!stats) return null;
        if (!stats.isDirectory()) {
            return !stats.isFile() && !stats.isSymbolicLink()
                ? { kind: 'unsupported' as const, relativePath: entry.relativePath }
                : null;
        }
        if (await isExactGitWorkspaceRoot(entry.sourcePath, input.registry)) {
            return {
                kind: 'nestedRepository' as const,
                path: normalizeWorkspacePath(entry.relativePath).replace(/\/$/u, ''),
            };
        }
        return null;
    });
    for (const outcome of outcomes) {
        if (!outcome) continue;
        if (outcome.kind === 'nestedRepository') refuseNestedRepository(outcome.path);
        input.unsupportedFilePaths?.push(outcome.relativePath);
    }
    return entries;
}

async function isExactGitWorkspaceRoot(sourcePath: string, registry?: ScmBackendRegistry): Promise<boolean> {
    const nested = await resolveWorkspaceTransferRootWithScmWorkspace({ sessionCwd: sourcePath, registry });
    return nested?.sessionRelativeCwd === '';
}

function refuseNestedRepository(path: string): never {
    throw new WorkspaceTransferUnsupportedPathError(path, `${path} is a separate Git repository inside this folder. Copy it separately.`);
}
