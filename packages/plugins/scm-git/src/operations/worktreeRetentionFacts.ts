import { createHash } from 'node:crypto';
import { readRepositoryFileSystem } from '../repositoryFileSystem.js';
import { basename, dirname, join } from 'node:path';
import { canonicalAbsolutePathsEqual } from '@happier-dev/plugin-sdk/fs';
import type { ScmWorktreeEnrichmentEntry } from '@happier-dev/plugin-sdk/scm';
import { inspectGitCheckoutIdentity, resolveGitAdminPath, type GitCheckoutIdentity } from '../checkoutIdentity.js';
import { runScmCommand } from '../runtime.js';
import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { parseGitStatusPorcelainShortZ } from '../statusParser.js';
import { parseGitWorktreeListPorcelain } from '../worktreeListParser.js';
import { resolveGitDefaultRef } from '../statusSnapshot.js';
import { detectPatchIdMergedInBase } from './worktreePatchIdMerged.js';

type Retention = NonNullable<ScmWorktreeEnrichmentEntry['retention']>;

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
        for (const worktree of orphan.worktrees) {
            const identity = await inspectGitCheckoutIdentity({ cwd: worktree.path });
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
    const command = (cwd: string, args: string[]) => runScmCommand({ bin: 'git', cwd, args, env: buildScmNonInteractiveEnv() });
    const [branches, refs, stashes, listed, remoteHeads] = await Promise.all([
        command(path, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(upstream)', 'refs/heads']),
        command(path, ['for-each-ref', '--format=%(refname)%00%(objectname)']),
        command(path, ['stash', 'list', '--format=%gd%x00%H']),
        command(path, ['worktree', 'list', '--porcelain', '-z']),
        command(path, ['for-each-ref', '--format=%(refname:short)%09%(symref:short)', 'refs/remotes/*/HEAD']),
    ]);
    if (![branches, refs, stashes, listed].every(result => result.success)) return undefined;
    const defaultRemoteRef = remoteHeads.success
        ? resolveGitDefaultRef({ remoteHeadRefsOutput: remoteHeads.stdout, remotes: [], upstreamRef: null })
        : null;
    const knownRefs = new Set<string>();
    for (const line of refs.stdout.split('\n')) {
        if (!line) continue;
        const separator = line.indexOf('\0');
        if (separator > 0) knownRefs.add(line.slice(0, separator));
    }
    const parsedBranches: { ref: string; oid: string; upstream: string }[] = [];
    for (const line of branches.stdout.split('\n')) {
        if (!line) continue;
        const [ref, oid, upstream = ''] = line.split('\0');
        if (!ref || !oid) return undefined;
        parsedBranches.push({ ref, oid, upstream });
    }
    const losses: NonNullable<Retention['losses']> = { unpushedBranches: [], stashes: [], changes: [], dependentWorktrees: [] };
    const aheadResults = await mapBounded(parsedBranches, RETENTION_INSPECT_CONCURRENCY, ({ oid, upstream }) => {
        const upstreamExists = upstream.length > 0 && knownRefs.has(upstream);
        return command(path, upstreamExists
            ? ['rev-list', '--count', `${upstream}..${oid}`] : ['rev-list', '--count', oid, '--not', '--remotes']);
    });
    const unpushedCandidates: { name: string; oid: string; ahead: number }[] = [];
    for (let index = 0; index < parsedBranches.length; index += 1) {
        const ahead = aheadResults[index]!;
        if (!ahead.success || !/^\d+$/u.test(ahead.stdout.trim())) return undefined;
        const count = Number(ahead.stdout.trim());
        if (count) {
            const branch = parsedBranches[index]!;
            unpushedCandidates.push({ name: branch.ref.slice('refs/heads/'.length), oid: branch.oid, ahead: count });
        }
    }
    if (defaultRemoteRef && unpushedCandidates.length > 0) {
        const basePatchIdsCache = new Map<string, Set<string>>();
        const patchIdResults = await mapBounded(unpushedCandidates, RETENTION_INSPECT_CONCURRENCY, (candidate) => (
            detectPatchIdMergedInBase({
                cwd: path,
                baseRef: defaultRemoteRef,
                headRef: candidate.oid,
                basePatchIdsCache,
            })
        ));
        for (let index = 0; index < unpushedCandidates.length; index += 1) {
            const candidate = unpushedCandidates[index]!;
            const mergedByPatchId = patchIdResults[index]!.mergedByPatchId;
            losses.unpushedBranches.push(
                mergedByPatchId
                    ? { name: candidate.name, ahead: candidate.ahead, mergedByPatchId: true }
                    : { name: candidate.name, ahead: candidate.ahead },
            );
        }
    } else {
        for (const candidate of unpushedCandidates) {
            losses.unpushedBranches.push({ name: candidate.name, ahead: candidate.ahead });
        }
    }
    for (const line of stashes.stdout.split('\n').filter(Boolean)) {
        const [name, oid] = line.split('\0');
        if (!name || !oid) return undefined;
        losses.stashes.push({ name, oid });
    }
    const files = readRepositoryFileSystem();
    const worktrees = parseGitWorktreeListPorcelain({ worktreesOutput: listed.stdout, currentWorktreePath: null });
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
        const status = await command(worktree.path, ['status', '--porcelain', '-z', '--untracked-files=all']);
        if (!status.success) return { kind: 'failed' as const };
        return { kind: 'ready' as const, stdout: status.stdout };
    });
    const statuses: string[] = [];
    for (let index = 0; index < worktrees.length; index += 1) {
        const check = worktreeChecks[index]!;
        if (check.kind === 'failed') return undefined;
        if (check.kind === 'missing') continue;
        const worktree = worktrees[index]!;
        statuses.push(worktree.path, check.stdout);
        for (const change of parseGitStatusPorcelainShortZ(check.stdout)) {
            losses.changes.push({ path: change.path, untracked: change.isUntracked, worktreePath: worktree.path });
        }
    }
    losses.dependentWorktrees.sort();
    return { kind: 'main', commonDirPath: identity.commonDirPath, losses,
        fingerprint: `sha256:${createHash('sha256').update(JSON.stringify([refs.stdout, stashes.stdout, listed.stdout, statuses])).digest('hex')}` };
}
