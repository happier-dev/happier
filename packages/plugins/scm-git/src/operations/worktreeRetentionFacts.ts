import { createHash } from 'node:crypto';
import { readRepositoryFileSystem } from '../repositoryFileSystem.js';
import { basename, dirname, join } from 'node:path';
import { canonicalAbsolutePathsEqual } from '@happier-dev/plugin-sdk/fs';
import type { ScmWorktreeEnrichmentEntry } from '@happier-dev/plugin-sdk/scm';
import type { BackendRuntimeWorktreesEnrichmentResponse } from '@happier-dev/plugin-sdk/scm/backend';
import { inspectGitCheckoutIdentity, resolveGitAdminPath, type GitCheckoutIdentity } from '../checkoutIdentity.js';
import { runScmCommand } from '../runtime.js';
import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { GIT_WORKTREE_CHANGES_STATUS_ARGS } from '@happier-dev/plugin-sdk/scm/git';
import { GIT_WORKTREE_REMOVAL_STATUS_OPTIONS } from '../worktreeRemovalIndex.js';
import { parseGitStatusPorcelainV2Z } from '../statusParser.js';
import { parseGitWorktreeListPorcelain, parseGitWorktreeListRecords } from '../worktreeListParser.js';
import { readGitWorktreeDefaultRefResolver } from '../worktreeDefaultRef.js';
import { observeGitBranchIntegrations, readGitCommitReach, type GitBranchIntegrationObservations } from './branchIntegration.js';

type Retention = NonNullable<ScmWorktreeEnrichmentEntry['retention']>
    & Pick<BackendRuntimeWorktreesEnrichmentResponse, 'gitMissingWorktreePaths'>;

/** Storage discovery uses the same orphan proof as retirement, without repairing registration. */
export async function resolveGitRetainedWorktreeRepository(path: string): Promise<string | null> {
    try {
        const files = readRepositoryFileSystem();
        const contents = Buffer.from(await files.readFile(files.commandPaths?.fromCommandPath(join(path, '.git')) ?? join(path, '.git'))).toString('utf8');
        const admin = resolveGitAdminPath(path, contents.trim());
        if (!admin) return null;
        const common = dirname(dirname(admin));
        const orphan = await inspectGitOrphanWorktreeWithList(path, common);
        if (orphan === null) return null;
        const identities = await mapBounded(orphan.worktrees, RETENTION_INSPECT_CONCURRENCY,
            (worktree) => inspectGitCheckoutIdentity({ cwd: worktree.path }));
        for (let index = 0; index < orphan.worktrees.length; index += 1) {
            const worktree = orphan.worktrees[index]!;
            const identity = identities[index];
            if (identity && canonicalAbsolutePathsEqual(identity.gitDirPath, common)
                && canonicalAbsolutePathsEqual(identity.commonDirPath, common)
                && canonicalAbsolutePathsEqual(identity.worktreePath, worktree.path)) return worktree.path;
        }
        return null;
    } catch { return null; }
}

async function inspectGitOrphanWorktreeWithList(
    path: string,
    commonDirPath: string,
    backReferenceBasePath = path,
    knownWorktrees?: ReturnType<typeof parseGitWorktreeListPorcelain>,
): Promise<{ backReference: string; worktrees: ReturnType<typeof parseGitWorktreeListPorcelain> } | null> {
    try {
        const leaf = join(path, '.git');
        const files = readRepositoryFileSystem();
        const addressedLeaf = files.commandPaths?.fromCommandPath(leaf) ?? leaf;
        const info = await files.lstat(addressedLeaf);
        const isRegularFile = typeof info.isFile === 'function' ? info.isFile() : (!info.isDirectory() && !info.isSymbolicLink());
        if (!isRegularFile || info.isSymbolicLink()) return null;
        const contents = Buffer.from(await files.readFile(addressedLeaf)).toString('utf8');
        const admin = resolveGitAdminPath(backReferenceBasePath, contents.trim());
        if (!admin) return null;
        if (!basename(admin) || !canonicalAbsolutePathsEqual(dirname(admin), join(commonDirPath, 'worktrees'))
            || canonicalAbsolutePathsEqual(admin, join(commonDirPath, 'worktrees'))) return null;
        try { await files.lstat(files.commandPaths?.fromCommandPath(admin) ?? admin); return null; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null; }
        let worktrees = knownWorktrees;
        if (worktrees === undefined) {
            const registered = await runScmCommand({ bin: 'git', cwd: commonDirPath,
                args: ['worktree', 'list', '--porcelain', '-z'], env: buildScmNonInteractiveEnv() });
            if (!registered.success) return null;
            worktrees = parseGitWorktreeListPorcelain({ worktreesOutput: registered.stdout, currentWorktreePath: null });
        }
        if (worktrees.some(worktree => canonicalAbsolutePathsEqual(worktree.path, path)
            || canonicalAbsolutePathsEqual(worktree.path, backReferenceBasePath))) return null;
        return { backReference: contents, worktrees };
    } catch { return null; }
}

/** A missing registration is proved by the original Git back-reference, never a directory name. */
export async function inspectGitOrphanWorktree(
    path: string,
    commonDirPath: string,
    backReferenceBasePath = path,
    knownWorktrees?: ReturnType<typeof parseGitWorktreeListPorcelain>,
): Promise<string | null> {
    const result = await inspectGitOrphanWorktreeWithList(path, commonDirPath, backReferenceBasePath, knownWorktrees);
    return result ? result.backReference : null;
}

/** Rename/discard proof shared by every SCM retention effect; a registered linked checkout stays on Git's path. */
export async function readGitRetentionKind(path: string, repositoryPath: string, backReferenceBasePath = path): Promise<'main' | 'common' | 'orphan' | null> {
    const [repository, identity] = await Promise.all([
        inspectGitCheckoutIdentity({ cwd: repositoryPath }),
        canonicalAbsolutePathsEqual(path, repositoryPath) ? Promise.resolve(null) : inspectGitCheckoutIdentity({ cwd: path }),
    ]);
    const resolvedIdentity = canonicalAbsolutePathsEqual(path, repositoryPath) ? repository : identity;
    if (repository && resolvedIdentity && canonicalAbsolutePathsEqual(resolvedIdentity.gitDirPath, resolvedIdentity.commonDirPath)
        && canonicalAbsolutePathsEqual(resolvedIdentity.worktreePath, path)
        && canonicalAbsolutePathsEqual(repository.commonDirPath, resolvedIdentity.commonDirPath)) return 'main';
    if (repository) {
        if (canonicalAbsolutePathsEqual(repository.commonDirPath, path)) return 'common';
        return await inspectGitOrphanWorktree(path, repository.commonDirPath, backReferenceBasePath) !== null ? 'orphan' : null;
    }
    const common = await runScmCommand({ bin: 'git', cwd: repositoryPath,
        args: ['rev-parse', '--path-format=absolute', '--git-common-dir'], env: buildScmNonInteractiveEnv() });
    if (common.success && canonicalAbsolutePathsEqual(common.stdout.trim(), path)) return 'common';
    return null;
}

const RETENTION_INSPECT_CONCURRENCY = 6;

async function mapBounded<T, R>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T) => Promise<R>,
): Promise<R[]> {
    if (items.length === 0) return [];
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    const workerCount = Math.min(concurrency, items.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        for (;;) {
            const index = nextIndex;
            if (index >= items.length) return;
            nextIndex = index + 1;
            results[index] = await worker(items[index]!);
        }
    }));
    return results;
}

/** Failure to read any loss fact leaves the main checkout unreviewable. No network/fetch is performed. */
export type ReadGitRetentionFactsPreResolved = Readonly<{
    repository?: GitCheckoutIdentity | null;
    orphanBackReference?: string | null;
    integrations?: GitBranchIntegrationObservations;
    /** Complete listings (`GIT_WORKTREE_CHANGES_STATUS_ARGS`) the same read already has, by worktree path. */
    completeStatuses?: ReadonlyMap<string, string>;
}>;

export async function readGitRetentionFacts(
    path: string,
    repositoryPath: string,
    preResolved?: ReadGitRetentionFactsPreResolved,
): Promise<Retention | undefined> {
    const repository = preResolved?.repository !== undefined
        ? preResolved.repository
        : await inspectGitCheckoutIdentity({ cwd: repositoryPath });
    if (!repository) return undefined;
    const backReference = preResolved?.orphanBackReference !== undefined
        ? preResolved.orphanBackReference
        : await inspectGitOrphanWorktree(path, repository.commonDirPath);
    if (backReference !== null) return { kind: 'orphan', commonDirPath: repository.commonDirPath,
        fingerprint: `sha256:${createHash('sha256').update(backReference).digest('hex')}` };
    const repositoryIsMain = canonicalAbsolutePathsEqual(repository.gitDirPath, repository.commonDirPath);
    if (repositoryIsMain && !canonicalAbsolutePathsEqual(path, repository.worktreePath)) {
        return undefined;
    }
    const identity = canonicalAbsolutePathsEqual(path, repositoryPath)
        ? repository
        : await inspectGitCheckoutIdentity({ cwd: path });
    if (!identity || !canonicalAbsolutePathsEqual(identity.gitDirPath, identity.commonDirPath)
        || !canonicalAbsolutePathsEqual(identity.commonDirPath, repository.commonDirPath)
        || !canonicalAbsolutePathsEqual(identity.worktreePath, path)) return undefined;
    const command = (cwd: string, args: string[], stdin?: string) =>
        runScmCommand({ bin: 'git', cwd, args, stdin, env: buildScmNonInteractiveEnv() });
    const [branches, refs, stashes, listed] = await Promise.all([
        command(path, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(upstream)%00%(upstream:track,nobracket)', 'refs/heads']),
        command(path, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref:short)']),
        command(path, ['stash', 'list', '--format=%gd%x00%H']),
        command(path, ['worktree', 'list', '--porcelain', '-z']),
    ]);
    if (![branches, refs, stashes, listed].every(result => result.success)) return undefined;
    const knownRefs = new Set<string>();
    const remoteOids = new Set<string>();
    const remoteHeadLines: string[] = [];
    for (const line of refs.stdout.split('\n')) {
        if (!line) continue;
        const parts = line.split('\0');
        const refName = parts[0] ?? '';
        const oid = parts[1] ?? '';
        const symref = parts[2] ?? '';
        if (refName) knownRefs.add(refName);
        if (refName.startsWith('refs/remotes/')) {
            if (oid) remoteOids.add(oid);
            if (symref && refName.endsWith('/HEAD')) {
                const shortRef = refName.slice('refs/remotes/'.length);
                if (shortRef.indexOf('/') === shortRef.lastIndexOf('/')) {
                    remoteHeadLines.push(`${shortRef}\t${symref}`);
                }
            }
        }
    }
    const parsedBranches: { ref: string; oid: string; upstream: string; track?: string }[] = [];
    for (const line of branches.stdout.split('\n')) {
        if (!line) continue;
        const parts = line.split('\0');
        const ref = parts[0] ?? '';
        const oid = parts[1] ?? '';
        const upstream = parts[2] ?? '';
        const track = parts.length >= 4 ? parts[3] : undefined;
        if (!ref || !oid) return undefined;
        parsedBranches.push({ ref, oid, upstream, track });
    }
    const losses: NonNullable<Retention['losses']> = { unpushedBranches: [], stashes: [], changes: [], dependentWorktrees: [] };
    const resolvedAhead = new Array<number | null>(parsedBranches.length).fill(null);
    const pendingRevListIndices: number[] = [];
    const withoutUpstreamIndices: number[] = [];
    for (let index = 0; index < parsedBranches.length; index += 1) {
        const branch = parsedBranches[index]!;
        const upstreamExists = branch.upstream.length > 0 && knownRefs.has(branch.upstream);
        if (upstreamExists && branch.track !== undefined && !branch.track.includes('gone')) {
            const aheadMatch = /\bahead (\d+)\b/u.exec(branch.track);
            if (aheadMatch) {
                resolvedAhead[index] = Number(aheadMatch[1]);
                continue;
            }
            if (branch.track === '' || /^behind \d+$/u.test(branch.track)) {
                resolvedAhead[index] = 0;
                continue;
            }
        } else if (!upstreamExists && remoteOids.has(branch.oid)) {
            resolvedAhead[index] = 0;
            continue;
        }
        (upstreamExists ? pendingRevListIndices : withoutUpstreamIndices).push(index);
    }
    const aheadResults = await mapBounded(pendingRevListIndices, RETENTION_INSPECT_CONCURRENCY, (branchIndex) => {
        const { oid, upstream } = parsedBranches[branchIndex]!;
        return command(path, ['rev-list', '--count', `${upstream}..${oid}`]);
    });
    for (let i = 0; i < pendingRevListIndices.length; i += 1) {
        const ahead = aheadResults[i]!;
        if (!ahead.success || !/^\d+$/u.test(ahead.stdout.trim())) return undefined;
        resolvedAhead[pendingRevListIndices[i]!] = Number(ahead.stdout.trim());
    }
    const unpushed = await readGitCommitReach({ cwd: path, notReachableFrom: ['--remotes'],
        heads: withoutUpstreamIndices.map(index => parsedBranches[index]!.oid) });
    if (!unpushed) return undefined;
    for (const index of withoutUpstreamIndices) resolvedAhead[index] = unpushed.get(parsedBranches[index]!.oid)!.commits;
    const unpushedCandidates: { name: string; oid: string; ahead: number }[] = [];
    for (let index = 0; index < parsedBranches.length; index += 1) {
        const count = resolvedAhead[index]!;
        if (count) {
            const branch = parsedBranches[index]!;
            unpushedCandidates.push({ name: branch.ref.slice('refs/heads/'.length), oid: branch.oid, ahead: count });
        }
    }
    const defaultRef = unpushedCandidates.length > 0
        ? (await readGitWorktreeDefaultRefResolver(path, remoteHeadLines.join('\n')))()
        : null;
    const integrations = defaultRef ? await observeGitBranchIntegrations({ cwd: path, baseRef: defaultRef,
        heads: unpushedCandidates.map(({ oid }) => oid), observations: preResolved?.integrations }) : null;
    for (const { name, oid, ahead } of unpushedCandidates) {
        losses.unpushedBranches.push(integrations?.get(oid)?.mergeStatus === 'merged_patch_id'
            ? { name, ahead, mergedByPatchId: true } : { name, ahead });
    }
    for (const line of stashes.stdout.split('\n').filter(Boolean)) {
        const [name, oid] = line.split('\0');
        if (!name || !oid) return undefined;
        losses.stashes.push({ name, oid });
    }
    const files = readRepositoryFileSystem();
    const worktrees = [...parseGitWorktreeListRecords(listed.stdout)]
        .sort((left, right) => left.path.localeCompare(right.path));
    const detachedHeads = new Set(worktrees.flatMap(({ bare, branch, headRevision }) =>
        !bare && branch === null && headRevision !== null && !remoteOids.has(headRevision) ? [headRevision] : []));
    if (detachedHeads.size > 0) {
        // Count the union so detached checkouts that share commits produce a single loss count.
        const detached = await command(path, ['rev-list', '--count', '--stdin', '--not', '--branches', '--remotes'],
            [...detachedHeads].join('\n') + '\n');
        const count = detached.stdout.trim();
        if (!detached.success || !/^\d+$/u.test(count)) return undefined;
        if (count !== '0') losses.unpushedBranches.push({ name: 'HEAD', ahead: Number(count) });
    }
    for (const worktree of worktrees) {
        if (!canonicalAbsolutePathsEqual(worktree.path, path)) losses.dependentWorktrees.push(worktree.path);
    }
    const worktreeChecks = await mapBounded(worktrees, RETENTION_INSPECT_CONCURRENCY, async (worktree) => {
        // Missing/prunable dependents still appear in confirmation; they have no readable working files.
        try { await files.lstat(files.commandPaths?.fromCommandPath(worktree.path) ?? worktree.path); }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' as const };
            return { kind: 'failed' as const };
        }
        const known = preResolved?.completeStatuses?.get(worktree.path);
        if (known !== undefined) return { kind: 'ready' as const, stdout: known };
        const status = await command(worktree.path, [...GIT_WORKTREE_REMOVAL_STATUS_OPTIONS, ...GIT_WORKTREE_CHANGES_STATUS_ARGS]);
        if (!status.success) return { kind: 'failed' as const };
        return { kind: 'ready' as const, stdout: status.stdout };
    });
    const statuses: string[] = [];
    const gitMissingWorktreePaths: string[] = [];
    for (let index = 0; index < worktrees.length; index += 1) {
        const check = worktreeChecks[index]!;
        if (check.kind === 'failed') return undefined;
        const worktree = worktrees[index]!;
        if (check.kind === 'missing') {
            gitMissingWorktreePaths.push(worktree.path);
            continue;
        }
        statuses.push(worktree.path, check.stdout);
        const changes = parseGitStatusPorcelainV2Z(check.stdout);
        for (const { path: changed } of changes.files) losses.changes.push({ path: changed, untracked: false, worktreePath: worktree.path });
        for (const changed of changes.notAdded) losses.changes.push({ path: changed, untracked: true, worktreePath: worktree.path });
    }
    losses.dependentWorktrees.sort();
    return { kind: 'main', commonDirPath: identity.commonDirPath, losses,
        ...(gitMissingWorktreePaths.length > 0 ? { gitMissingWorktreePaths } : {}),
        fingerprint: `sha256:${createHash('sha256').update(JSON.stringify([refs.stdout, stashes.stdout, listed.stdout, statuses])).digest('hex')}` };
}
