import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm';
import type { ScmBackendRegistry } from '../registry';
import type { ScmHostingProviderKind } from '@happier-dev/protocol/scm/pullRequests';
import { runWithScmBackendRegistryLease } from '../scmBackendCatalog';
import { resolveScmSelectionOutcome } from '../resolveScmSelection';
import { buildScmWorkspaceIntegrationWorkspaceExportArtifactsWithBlobProviderFromTransferEntries } from './workspaceExportArtifacts';
import { logger } from '@/ui/logger';

/** Missing or unreadable source is not an unsupported backend capability. */
async function requireWorkspaceCommitSelection(sourcePath: string, registry: ScmBackendRegistry) {
    const outcome = await resolveScmSelectionOutcome({ workingDirectory: sourcePath, cwd: sourcePath, registry });
    if (outcome.kind === 'selected') return outcome;
    const cause = outcome.kind === 'undetermined' ? outcome.error
        : Object.assign(new Error('The workspace folder has no repository'), { errorCode: SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY });
    throw Object.assign(new Error('SCM source is unavailable', { cause }), { code: 'git_selection_unavailable' });
}

/** Reviewed source already has a commit. Confirm it has a usable repository for acquisition. */
export async function requireWorkspaceCommitRepository(sourcePath: string, signal?: AbortSignal): Promise<void> {
    await runWithScmBackendRegistryLease(undefined, async registry => {
        signal?.throwIfAborted();
        await requireWorkspaceCommitSelection(sourcePath, registry);
        signal?.throwIfAborted();
    });
}

/** Read the base repository's reviewed change head through the selected SCM backend. */
export async function fetchWorkspacePullRequestHead(input: Omit<Parameters<typeof fetchWorkspaceCommitRef>[0], 'ref'> & Readonly<{
    provider: ScmHostingProviderKind; number: number;
}>): Promise<void> {
    const { provider, number, ...checkout } = input;
    // The GitHub plugin loads with the first pull request, not with the daemon.
    const ref = provider === 'github' ? (await import('@happier-dev/plugins-scm-github/daemon')).githubPullRequestHeadRef(number)
        : provider === 'gitlab' ? `refs/merge-requests/${number}/head` : null;
    if (ref === null) throw Object.assign(new Error('SCM pull request ref is unavailable'), {
        code: SCM_OPERATION_ERROR_CODES.NOT_FOUND,
    });
    return fetchWorkspaceCommitRef({ ...checkout, ref });
}

/** Configured-remote authority and fetched-ref verification stay with the selected SCM backend. */
export async function fetchWorkspaceCommitRef(input: Readonly<{
    sourcePath: string; cloneUrl: string; ref: string; expectedCommitSha: string; useConnectedAccount?: boolean;
    signal?: AbortSignal; registry?: ScmBackendRegistry;
}>): Promise<void> {
    await runWithScmBackendRegistryLease(input.registry, async registry => {
        input.signal?.throwIfAborted();
        const resolved = await requireWorkspaceCommitSelection(input.sourcePath, registry);
        const fetch = resolved.selection.backend.workspaceIntegration?.fetchCommitRef;
        if (!fetch) throw Object.assign(new Error('SCM ref fetch is unavailable'), { code: 'unsupported' });
        await fetch({ context: resolved.context, cloneUrl: input.cloneUrl,
            ref: input.ref, expectedCommitSha: input.expectedCommitSha,
            useConnectedAccount: input.useConnectedAccount, signal: input.signal });
        input.signal?.throwIfAborted();
    });
}

/** Ref selection belongs to the same admitted SCM backend as immutable export. */
export async function resolveWorkspaceCommitRef(input: Readonly<{
    sourcePath: string; ref: string; cloneUrl?: string; published?: true; signal?: AbortSignal; registry?: ScmBackendRegistry;
}>): Promise<string> {
    return runWithScmBackendRegistryLease(input.registry, async registry => {
        input.signal?.throwIfAborted();
        const resolved = await requireWorkspaceCommitSelection(input.sourcePath, registry);
        const resolver = resolved.selection.backend.workspaceIntegration?.resolveCommitRef;
        if (!resolver) throw Object.assign(new Error('SCM ref resolution is unavailable'), { code: 'unsupported' });
        const sha = await resolver({ context: resolved.context, ref: input.ref,
            ...(input.cloneUrl ? { cloneUrl: input.cloneUrl } : {}), ...(input.published ? { published: true as const } : {}), signal: input.signal });
        input.signal?.throwIfAborted();
        if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(sha)) throw Object.assign(new Error('An immutable commit is required'), { code: 'git_selection_unavailable' });
        return sha;
    });
}

/** The existing SCM catalog selects the exporter; no worktree-transfer fallback is safe here. */
export async function exportWorkspaceCommit(input: Readonly<{
    sourcePath: string;
    commitSha: string;
    artifactDirectory: string;
    signal?: AbortSignal;
    registry?: ScmBackendRegistry;
}>) {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(input.commitSha)) {
        throw Object.assign(new Error('An immutable commit is required'), { code: 'git_selection_unavailable' });
    }
    return runWithScmBackendRegistryLease(input.registry, async registry => {
        input.signal?.throwIfAborted();
        const resolved = await requireWorkspaceCommitSelection(input.sourcePath, registry);
        const exporter = resolved.selection.backend.workspaceIntegration?.exportCommit;
        if (!exporter) throw Object.assign(new Error('SCM commit export is unavailable'), { code: 'unsupported' });
        const exported = await exporter({ context: resolved.context, commitSha: input.commitSha,
            artifactDirectory: input.artifactDirectory, signal: input.signal });
        try {
            input.signal?.throwIfAborted();
            if (exported.commitSha !== input.commitSha) throw Object.assign(new Error('Source commit changed'), { code: 'approval_stale' });
            const artifacts = await buildScmWorkspaceIntegrationWorkspaceExportArtifactsWithBlobProviderFromTransferEntries({ entries: exported.entries });
            // The shared portable manifest normalizes names. An immutable export may
            // never silently rename or omit a committed file at that boundary.
            const paths = new Set(artifacts.workspaceExportArtifacts.manifest.entries.filter(entry => entry.kind !== 'directory').map(entry => entry.relativePath));
            if (!exported.entries.every(entry => paths.delete(entry.relativePath)) || paths.size !== 0) {
                try { await artifacts.blobProvider.dispose?.(); }
                catch (cleanupError) {
                    logger.warnLocalFile('[workspaceCommitExport] Failed to dispose commit export blob provider', { cleanupError });
                }
                throw Object.assign(new Error('Commit paths cannot be materialized exactly'), { code: 'unsupported' });
            }
            return { ...artifacts, commitSha: exported.commitSha,
                ...(exported.commitSubject === undefined ? {} : { commitSubject: exported.commitSubject }), dispose: exported.dispose };
        } catch (error) {
            try { await exported.dispose(); }
            catch (cleanupError) {
                logger.warnLocalFile('[workspaceCommitExport] Failed to dispose SCM commit export after failure', { cleanupError });
            }
            throw error;
        }
    });
}
