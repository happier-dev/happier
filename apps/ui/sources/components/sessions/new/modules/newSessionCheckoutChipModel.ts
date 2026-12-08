import {
    normalizeScmHostingRepositoryIdentity,
    readScmHostingRepositoryIdentity,
    resolveScmRemoteWebLink,
    sameScmHostingRepositoryIdentity,
    ScmPullRequestReferenceSchema,
    type ScmHostingRepositoryIdentityV1,
    type ScmPullRequestReference,
} from '@happier-dev/protocol/scm';
import type { WorkspaceCheckoutKind } from '@happier-dev/protocol/workspaces';
import { isManagedWorkspaceRefV2, type WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

import type { NewSessionCheckoutCreationDraft } from '@/sync/domains/state/newSessionCheckoutDraft';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { isFirstPartyGitScmBackendId } from '@/scm/registry/firstPartyScmBackendIdentity';

import { buildWorktreeCheckoutOptionId } from './worktreeCheckoutOptionId';
import { canonicalizeWorktreePath } from './worktreePathComparison';

export type NewSessionCheckoutChipOption =
    | Readonly<{
        id: 'current_path';
        kind: 'current_path';
        path: string;
      }>
    | Readonly<{
        id: `checkout:${string}`;
        kind: 'linked_checkout';
        path: string;
        displayName: string;
        checkoutKind: WorkspaceCheckoutKind;
        gitBranch: string | null;
      }>
    | Readonly<{
        id: 'create_git_worktree';
        kind: 'create_git_worktree';
      }>;

export type NewSessionCheckoutChipModel = Readonly<{
    selectedOptionId: NewSessionCheckoutChipOption['id'];
    options: ReadonlyArray<NewSessionCheckoutChipOption>;
}>;

type WorktreePathComparisonContext = Readonly<{
    machineHomeDir?: string | null;
    machinePlatform?: string | null;
}>;

function normalizePath(raw: unknown, context: WorktreePathComparisonContext): string {
    return typeof raw === 'string'
        ? canonicalizeWorktreePath(raw, context.machineHomeDir ?? null, context.machinePlatform ?? null) ?? ''
        : '';
}

function isPathAtOrWithinRoot(path: string, rootPath: string): boolean {
    if (path === rootPath) {
        return true;
    }

    const nextCharacter = path.charAt(rootPath.length);
    return path.startsWith(rootPath) && (nextCharacter === '/' || nextCharacter === '\\');
}

function resolvePathDisplayName(path: string): string {
    const normalized = path.replace(/\\/g, '/');
    const segments = normalized.split('/').filter((segment) => segment.length > 0);
    return segments.at(-1) ?? path;
}

function supportsRepoWorktreeChip(snapshot: ScmWorkingSnapshot | null): boolean {
    return snapshot?.repo.isRepo === true
        && isFirstPartyGitScmBackendId(snapshot.repo.backendId);
}

function readPathOnDeployment(value: string, deployment: string): string | null {
    try {
        const url = new URL(value);
        const base = new URL(deployment);
        if (url.origin !== base.origin || url.username || url.password) return null;
        const prefix = `${base.pathname.replace(/\/$/, '')}/`;
        return url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length).replace(/\/$/, '') : null;
    } catch {
        return null;
    }
}

export function resolvePromptLinkCheckoutHint(
    hint: Readonly<{ project?: string; pr?: string }>,
    snapshot: ScmWorkingSnapshot | null,
    home?: Readonly<{ serverId: string; workspaces: readonly WorkspaceRefV1[] }>,
): Readonly<{
    projectMatches: boolean;
    pullRequest: 'checkout' | 'folder' | 'invalid' | null;
    workspace?: WorkspaceRefV1;
    reference?: ScmPullRequestReference;
}> {
    const { project, pr } = hint;
    const parsed = pr ? ScmPullRequestReferenceSchema.safeParse(/^#?\d+$/.test(pr)
        ? { number: Number(pr.replace(/^#/, '')) }
        : pr.includes('://') ? { url: pr } : { headBranch: pr }) : null;
    const reference = parsed?.success ? parsed.data : undefined;
    const url = reference && 'url' in reference && typeof reference.url === 'string' ? reference.url : null;
    const matchesHostedProject = (identity: ScmHostingRepositoryIdentityV1, repository: string | null) =>
        sameScmHostingRepositoryIdentity(identity, normalizeScmHostingRepositoryIdentity({ ...identity, repository }));
    const matchesProject = (identity: ScmHostingRepositoryIdentityV1) => Boolean(project && matchesHostedProject(
        identity, project.includes('://') ? readPathOnDeployment(project, identity.deployment)?.replace(/\.git$/, '') ?? null : project,
    ));
    const matchesPullRequestUrl = (identity: ScmHostingRepositoryIdentityV1) => {
        if (!url) return true;
        const path = readPathOnDeployment(url, identity.deployment);
        const repositoryLength = identity.repository.split('/').length;
        const segments = path?.split('/') ?? [];
        return segments.length > repositoryLength && matchesHostedProject(identity, segments.slice(0, repositoryLength).join('/'));
    };

    const identity = readScmHostingRepositoryIdentity(snapshot?.hostingProvider);
    const currentProject = identity ? matchesProject(identity) : Boolean(project && snapshot?.repo.remotes?.some(remote => {
        const current = resolveScmRemoteWebLink(remote.fetchUrl ?? '');
        return current && (project === current.path || project === current.url);
    }));
    const workspace = home && (project || url) ? home.workspaces.find(candidate => {
        if (!candidate.repositoryIdentity || !areServerProfileIdentifiersEquivalent(home.serverId, candidate.serverId)) return false;
        return (!project || matchesProject(candidate.repositoryIdentity)) && matchesPullRequestUrl(candidate.repositoryIdentity);
    }) : undefined;
    const currentCheckout = supportsRepoWorktreeChip(snapshot) && (!project || currentProject)
        && (!url || (identity !== null && matchesPullRequestUrl(identity)));
    const savedCheckout = workspace && !isManagedWorkspaceRefV2(workspace);
    const projectMatches = currentProject || Boolean(project && workspace);
    if (!parsed) return { projectMatches, pullRequest: null, ...(!currentProject && workspace ? { workspace } : {}) };
    if (!reference) return { projectMatches, pullRequest: 'invalid' };
    return currentCheckout || savedCheckout
        ? { projectMatches, pullRequest: 'checkout', reference, ...(!currentCheckout && workspace ? { workspace } : {}) }
        : { projectMatches, pullRequest: 'folder' };
}

function resolveMainRepoWorktreePath(
    snapshot: ScmWorkingSnapshot | null,
    fallbackPath: string,
    context: WorktreePathComparisonContext,
): string {
    const mainWorktreePath = (snapshot?.repo.worktrees ?? [])
        .map((worktree) => normalizePath(worktree.path, context))
        .find((path, index) => Boolean(snapshot?.repo.worktrees?.[index]?.isMain) && path.length > 0);
    return mainWorktreePath || fallbackPath;
}

export function resolveNewSessionCheckoutChipModel(params: Readonly<{
    selectedPath: string;
    machineHomeDir?: string | null;
    machinePlatform?: string | null;
    checkoutCreationDraft: NewSessionCheckoutCreationDraft | null;
    repoSnapshot: ScmWorkingSnapshot | null;
}>): NewSessionCheckoutChipModel {
    const comparisonContext: WorktreePathComparisonContext = {
        machineHomeDir: params.machineHomeDir ?? null,
        machinePlatform: params.machinePlatform ?? null,
    };
    const selectedPath = normalizePath(params.selectedPath, comparisonContext);
    if (!selectedPath) {
        return {
            selectedOptionId: 'current_path',
            options: [{ id: 'current_path', kind: 'current_path', path: selectedPath }],
        };
    }

    const repoRootPath = normalizePath(params.repoSnapshot?.repo.rootPath, comparisonContext) || selectedPath;
    const noWorktreePath = resolveMainRepoWorktreePath(params.repoSnapshot, repoRootPath, comparisonContext);
    const baseOptions: NewSessionCheckoutChipOption[] = [{
        id: 'current_path',
        kind: 'current_path',
        path: noWorktreePath,
    }];
    if (!supportsRepoWorktreeChip(params.repoSnapshot)) {
        return {
            selectedOptionId: 'current_path',
            options: baseOptions,
        };
    }

    const checkoutOptions: Array<Extract<NewSessionCheckoutChipOption, { kind: 'linked_checkout' }>> = Array.from(
        new Map(
            (params.repoSnapshot?.repo.worktrees ?? [])
                .map((worktree) => ({
                    ...worktree,
                    path: normalizePath(worktree.path, comparisonContext),
                }))
                .filter((worktree) => worktree.path.length > 0 && worktree.path !== noWorktreePath)
                .map((worktree) => [worktree.path, worktree] as const),
        ).values(),
    )
        .sort((left, right) => {
            const leftLabel = left.branch ?? resolvePathDisplayName(left.path);
            const rightLabel = right.branch ?? resolvePathDisplayName(right.path);
            return leftLabel.localeCompare(rightLabel);
        })
        .map((worktree) => ({
            id: buildWorktreeCheckoutOptionId(worktree.path, comparisonContext),
            kind: 'linked_checkout' as const,
            path: worktree.path,
            displayName: worktree.branch ?? resolvePathDisplayName(worktree.path),
            checkoutKind: 'git_worktree' as const,
            gitBranch: worktree.branch ?? null,
        }));

    const options: NewSessionCheckoutChipOption[] = [
        ...baseOptions,
        {
            id: 'create_git_worktree',
            kind: 'create_git_worktree',
        },
        ...checkoutOptions,
    ];

    if (params.checkoutCreationDraft?.kind === 'git_worktree') {
        return {
            selectedOptionId: 'create_git_worktree',
            options,
        };
    }

    const selectedExistingCheckout = checkoutOptions
        .filter((option) => isPathAtOrWithinRoot(selectedPath, normalizePath(option.path, comparisonContext)))
        .sort((left, right) =>
            normalizePath(right.path, comparisonContext).length - normalizePath(left.path, comparisonContext).length)
        .at(0);
    if (selectedExistingCheckout) {
        return {
            selectedOptionId: selectedExistingCheckout.id,
            options,
        };
    }

    return {
        selectedOptionId: 'current_path',
        options,
    };
}
