import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import type { ScmBackendRegistry } from '@/scm/registry';
import { SCM_WORKTREES_ENRICHMENT_MAX_PATHS, type ScmStatusSnapshotRequest, type ScmStatusSnapshotResponse,
    type ScmWorkingSnapshot, type ScmWorktreeEnrichmentEntry } from '@happier-dev/protocol/scm';
import type { BackendRuntimeWorktreesEnrichmentResponse } from '@happier-dev/plugin-sdk/scm/backend';
import { createScmProjectKey } from '@/scm/resolveScmSelection';
import { runScmRoute } from '@/scm/rpc/dispatch';
import { runWithScmBackendRegistryLease } from '@/scm/scmBackendCatalog';
import { isCanonicalAbsolutePathInsideRoot, resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';
import { readWorktreeChangeFingerprint, readWorktreeChangeStatus } from '@/scm/readWorktreeChangeFingerprint';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import type { StorageWorktree } from '@/storage/categories/types';
import { dirname, join } from 'node:path';
import { WORKTREE_RELATIVE_PARENT_DIR } from '@happier-dev/protocol/scm/worktreeName';

const STORAGE_WORKTREE_SCAN_CONCURRENCY = 4;

async function runBounded<T>(
    items: readonly T[],
    limit: number,
    work: (item: T, index: number) => Promise<void>,
): Promise<void> {
    if (items.length === 0) return;
    let cursor = 0;
    const workerCount = Math.min(limit, items.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        for (;;) {
            const index = cursor++;
            if (index >= items.length) return;
            await work(items[index]!, index);
        }
    }));
}

export function readStorageWorktreePullRequestState(pr: Pick<NonNullable<ScmWorkingSnapshot['pullRequestStatus']>, 'openPullRequest' | 'authState'> | null | undefined): StorageWorktree['pullRequestState'] {
    const state = pr?.openPullRequest?.state;
    if (state === 'draft' || state === 'open') return 'open';
    if (state === 'closed' || state === 'merged') return state;
    if (state === 'unknown') return undefined;
    return pr?.authState === 'authenticated' || pr?.authState === 'unsupported' ? null : undefined;
}

export async function readStorageWorktrees(input: Readonly<{
    cwds: readonly string[];
    /** Trusted indexed directories, inspected on demand rather than registered as Projects. */
    candidatePaths?: readonly string[];
    /** Already inspected in the caller's current snapshot; do not recapture an enclosing root. */
    knownRoots?: readonly string[];
    happyHomeDir?: string;
    registry?: ScmBackendRegistry;
    trashRoots?: readonly string[];
}>): Promise<readonly StorageWorktree[]> {
    // Indexed siblings are independent filesystem observations. Walk each
    // ancestry in parallel so scan ingestion cannot delay an entire page once
    // per candidate. Promise.all preserves candidate order for SCM discovery.
    const knownRootKeys = input.knownRoots?.length
        ? new Set(input.knownRoots.map(root => resolveCanonicalAbsolutePath(root)?.comparisonKey).filter((k): k is string => k !== undefined))
        : null;
    const unresolved = new Set<string>();
    const markers = await Promise.all([...new Set(input.candidatePaths)].map(async requested => {
        let path = requested;
        for (;;) {
            if (path !== requested && knownRootKeys) {
                const pathKey = resolveCanonicalAbsolutePath(path)?.comparisonKey;
                if (pathKey !== undefined && knownRootKeys.has(pathKey)) return;
            }
            // Markers only locate the SCM consultation; they confer no cleanup authority.
            try { await lstat(join(path, '.git')); return path; }
            catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                // Inaccessible ancestry is unresolved SCM evidence for this item,
                // never proof of a non-repository or a failure of the entire page.
                if (code === 'EACCES' || code === 'EPERM') { unresolved.add(requested); return; }
                if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
            }
            const parent = dirname(path);
            if (parent === path) return;
            path = parent;
        }
    }));
    const candidates = new Set(markers.filter((path): path is string => path !== undefined));
    const unavailable = [...new Set(input.candidatePaths)].filter(path => unresolved.has(path)).map(path => ({ path, repositoryRoot: path }));
    if (!input.cwds.length && !candidates.size) return unavailable;
    return runWithScmBackendRegistryLease(input.registry, async registry => {
        // One inspection's consumers share the same worktree evidence. A later
        // review/effect calls this owner again and receives entirely fresh facts.
        const snapshots = new Map<string, Promise<ScmStatusSnapshotResponse>>();
        const coveredRoots = new Set<string>();
        const changeStatuses = new Map<string, Promise<string | undefined>>();
        const fingerprints = new Map<string, ReturnType<typeof readWorktreeChangeFingerprint>>();
        const readSnapshot = (cwd: string) => runScmRoute<ScmStatusSnapshotRequest, ScmStatusSnapshotResponse>({
            request: { cwd }, workingDirectory: cwd, registry, onNonRepository: () => ({ success: false }),
            runWithBackend: ({ context, selection }) => {
                const root = selection.detection.rootPath;
                const key = root ? resolveCanonicalAbsolutePath(root)?.comparisonKey : undefined;
                const captured = key ? snapshots.get(key) : undefined;
                if (captured) return captured;
                // Another checkout of a repository this inspection already covers adds no facts.
                if (key && coveredRoots.has(key)) return Promise.resolve({ success: false });
                const current = selection.backend.statusSnapshot
                    ? Promise.resolve(selection.backend.statusSnapshot({ context, request: { cwd } })) : Promise.resolve({ success: false });
                if (key) snapshots.set(key, current);
                return current;
            },
        });
        // SCM counts porcelain changes. Storage's fingerprint also checks what Git status skips.
        const readChangeStatus = (path: string) => {
            const key = resolveCanonicalAbsolutePath(path)?.comparisonKey ?? path;
            let current = changeStatuses.get(key);
            if (!current) { current = readWorktreeChangeStatus(path, { includeSkippedEdits: true }).catch(() => undefined); changeStatuses.set(key, current); }
            return current;
        };
        const readFingerprint = (path: string) => {
            const key = resolveCanonicalAbsolutePath(path)?.comparisonKey ?? path;
            let current = fingerprints.get(key);
            if (!current) {
                current = readChangeStatus(path).then(status => status === undefined ? { kind: 'unavailable' as const }
                    : readWorktreeChangeFingerprint(path, { isCheckoutRoot: true, status, includeStatusHiddenPaths: true }));
                fingerprints.set(key, current);
            }
            return current;
        };
        const worktrees = new Map<string, StorageWorktree>(unavailable.map(item => [item.path, item]));
        const candidateList = [...candidates];
        const candidateKeys = new Set<string>();
        for (const path of candidateList) {
            const key = resolveCanonicalAbsolutePath(path)?.comparisonKey;
            if (key !== undefined) candidateKeys.add(key);
            // Unavailable/older classifiers leave an explicit Check item; no filesystem bypass.
            worktrees.set(path, { path, repositoryRoot: path });
        }
        const anchorByIndex = new Array<string | undefined>(candidateList.length);
        await runBounded(candidateList, STORAGE_WORKTREE_SCAN_CONCURRENCY, async (path, index) => {
            const selected = await registry.selectBackend({ cwd: path, workingDirectory: path, includeRetainedWorktrees: true }).catch(() => null);
            if (selected?.detection.rootPath) anchorByIndex[index] = selected.detection.rootPath;
        });
        const anchors = anchorByIndex.filter((root): root is string => root !== undefined);
        const visited = new Set<string>();
        await runBounded([...new Set([...input.cwds, ...anchors])], STORAGE_WORKTREE_SCAN_CONCURRENCY, async (cwd) => {
            const result = await readSnapshot(cwd);
            if (!result.success || !result.snapshot?.repo.rootPath) return;
            const repositoryRoot = result.snapshot.repo.worktrees.find(worktree => worktree.isMain)?.path ?? result.snapshot.repo.rootPath;
            if (visited.has(repositoryRoot)) return;
            visited.add(repositoryRoot);
            for (const worktree of result.snapshot.repo.worktrees) {
                const key = resolveCanonicalAbsolutePath(worktree.path)?.comparisonKey;
                if (key !== undefined) coveredRoots.add(key);
            }
            const managedParent = join(repositoryRoot, WORKTREE_RELATIVE_PARENT_DIR);
            const registered = result.snapshot.repo.worktrees.filter(worktree => {
                if (input.trashRoots?.some(root => isCanonicalAbsolutePathInsideRoot(root, worktree.path))) return false;
                if (worktree.isMain || isCanonicalAbsolutePathInsideRoot(managedParent, worktree.path)) return true;
                const worktreeKey = resolveCanonicalAbsolutePath(worktree.path)?.comparisonKey;
                return worktreeKey !== undefined && candidateKeys.has(worktreeKey);
            });
            const snapshot = result.snapshot;
            const listedStatuses = new Map<string, string>();
            await runBounded(registered, STORAGE_WORKTREE_SCAN_CONCURRENCY, async worktree => {
                const status = await readChangeStatus(worktree.path);
                if (status !== undefined) listedStatuses.set(worktree.path, status);
            });
            const pullRequests = new Map<string, Pick<StorageWorktree, 'pullRequestState' | 'pullRequestNumber'>>();
            const enriched = await runScmRoute<{ cwd: string }, BackendRuntimeWorktreesEnrichmentResponse>({
                request: { cwd: repositoryRoot }, workingDirectory: repositoryRoot, registry,
                onNonRepository: () => ({ success: false, worktrees: [] }),
                runWithBackend: async ({ context, selection }) => {
                    const facts: ScmWorktreeEnrichmentEntry[] = [];
                    let gitMissingWorktreePaths: readonly string[] | undefined;
                    const requested = [...new Set([...registered.map(worktree => worktree.path), ...candidates])];
                    for (let offset = 0; offset < requested.length; offset += SCM_WORKTREES_ENRICHMENT_MAX_PATHS) {
                        const response = await selection.backend.worktreesEnrichment?.({ context, request: {
                            cwd: repositoryRoot, worktreePaths: requested.slice(offset, offset + SCM_WORKTREES_ENRICHMENT_MAX_PATHS),
                        }, gitWorktreeChangeStatuses: listedStatuses });
                        if (response?.success) {
                            facts.push(...(response.worktrees ?? []));
                            gitMissingWorktreePaths ??= response.gitMissingWorktreePaths;
                        }
                    }
                    const upstreams = new Map(facts.map(entry => [entry.path, entry.upstream]));
                    const statuses = await selection.backend.workspaceIntegration?.readWorktreePullRequestStatuses?.({ context, snapshot,
                        worktrees: registered.flatMap(({ path, branch }) => {
                            const upstream = upstreams.get(path);
                            return upstream === undefined ? [] : [{ path, branch, upstream,
                                projectKey: createScmProjectKey({ workingDirectory: path, cwd: path }) }];
                        }),
                    // Missing hosting evidence stays unknown; it never discards the Git facts read above.
                    }).catch(() => undefined);
                    for (const { path, pullRequestStatus } of statuses ?? []) {
                        const number = pullRequestStatus?.openPullRequest?.number;
                        pullRequests.set(path, { pullRequestState: readStorageWorktreePullRequestState(pullRequestStatus),
                            ...(number ? { pullRequestNumber: number } : {}) });
                    }
                    return { success: true, worktrees: facts, gitMissingWorktreePaths };
                },
            });
            const factsByPath = new Map((enriched.worktrees ?? []).map(facts => [facts.path, facts] as const));
            for (const facts of factsByPath.values()) {
                if (facts.retention?.kind !== 'orphan') continue;
                worktrees.set(facts.path, { path: facts.path, repositoryRoot, facts, pullRequestState: null,
                    fingerprint: facts.retention.fingerprint, retentionKind: 'orphan',
                    retentionSupported: result.snapshot.capabilities.worktreeRetention === true });
            }
            const gitMissingWorktreePaths = new Set(enriched.gitMissingWorktreePaths);
            let main: StorageWorktree | undefined;
            await runBounded(registered, STORAGE_WORKTREE_SCAN_CONCURRENCY, async worktree => {
                const missing = gitMissingWorktreePaths.has(worktree.path);
                const fingerprint = missing ? undefined : await readFingerprint(worktree.path);
                const facts = factsByPath.get(worktree.path);
                const hidden = fingerprint?.kind === 'available' ? fingerprint.statusHiddenPaths?.length ?? 0 : 0;
                // Git inventory also gives bare repositories a null branch. A successful checkout
                // status distinguishes detached checkouts using a read Storage already has.
                const branchKnown = !missing && (worktree.branch !== null || listedStatuses.has(worktree.path));
                const entry: StorageWorktree = { path: worktree.path, repositoryRoot, isMain: worktree.isMain,
                    ...(branchKnown ? { worktreeBranch: worktree.branch } : {}),
                    facts: facts && hidden ? { ...facts, changeCount: (facts.changeCount ?? 0) + hidden } : facts, ...pullRequests.get(worktree.path),
                    retentionSupported: snapshot.capabilities.worktreeRetention === true,
                    ...(fingerprint?.kind === 'available' ? { fingerprint: fingerprint.fingerprint } : {}),
                };
                worktrees.set(worktree.path, entry);
                if (worktree.isMain && main === undefined) main = entry;
            });
            // Repository-wide loss facts include external dependents. Their contents use the
            // existing canonical change fingerprint, alongside SCM's refs/stashes/topology proof.
            const mainFacts = main?.facts;
            const retention = mainFacts?.retention;
            if (main && mainFacts && retention?.kind === 'main') {
                const readableDependents = (retention.losses?.dependentWorktrees ?? []).filter(path => !gitMissingWorktreePaths.has(path));
                const dependentFingerprints = await mapWithConcurrency(readableDependents,
                    STORAGE_WORKTREE_SCAN_CONCURRENCY, async path => [path, await readFingerprint(path)] as const);
                const fingerprint = main.fingerprint && dependentFingerprints.every(([, value]) => value.kind === 'available')
                    ? `sha256:${createHash('sha256').update(JSON.stringify([main.fingerprint, retention.fingerprint, dependentFingerprints])).digest('hex')}` : undefined;
                const mainFingerprint = await readFingerprint(main.path);
                const hiddenChanges = ([[main.path, mainFingerprint] as const, ...dependentFingerprints])
                    .flatMap(([worktreePath, value]) => value.kind === 'available'
                        ? (value.statusHiddenPaths ?? []).map(path => ({ path, worktreePath, untracked: false }))
                        : []);
                const facts = retention.losses && hiddenChanges.length > 0
                    ? { ...mainFacts, retention: { ...retention, losses: {
                        ...retention.losses, changes: [...retention.losses.changes, ...hiddenChanges],
                    } } }
                    : mainFacts;
                const entry = { ...main, facts, fingerprint };
                worktrees.set(main.path, entry);
                if (!input.trashRoots?.some(root => isCanonicalAbsolutePathInsideRoot(root, retention.commonDirPath))) {
                    worktrees.set(retention.commonDirPath, { ...entry, path: retention.commonDirPath, retentionKind: 'common' });
                }
            }
        });
        return [...worktrees.values()];
    }, { happyHomeDir: input.happyHomeDir });
}
