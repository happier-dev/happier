import { readRepositoryFileSystem } from './repositoryFileSystem.js';
import { join } from 'node:path';
import type { ScmWorktree, ScmWorktreeEnrichmentEntry } from '@happier-dev/plugin-sdk/scm';
import { runScmCommand, type ScmExecResult } from './runtime.js';
import { inspectGitCheckoutIdentity } from './checkoutIdentity.js';
import { parseGitStatusPorcelainShortZ } from './statusParser.js';
import { resolveGitDefaultRef } from './statusSnapshot.js';
import { buildScmNonInteractiveEnv } from './providers/shared/nonInteractiveEnv.js';
import { detectPatchIdMergedInBase } from './operations/worktreePatchIdMerged.js';

export const DEFAULT_WORKTREE_STATUS_CONCURRENCY = 8;
export const DEFAULT_WORKTREE_STATUS_PER_CALL_TIMEOUT_MS = 1500;
export type WorktreeStatusEnrichmentDetail = 'summary' | 'full';
type EnrichmentOptions = Readonly<{
    concurrency?: number;
    perCallTimeoutMs?: number;
    onPerWorktreeStart?: (path: string) => void;
    onPerWorktreeFinish?: (path: string) => void;
}>;
export type EnrichGitWorktreesWithStatusInput = EnrichmentOptions & Readonly<{
    worktrees: ReadonlyArray<ScmWorktree>; includeWorktreeStatus: boolean | undefined;
}>;
export async function enrichGitWorktreesWithStatus(input: EnrichGitWorktreesWithStatusInput): Promise<ScmWorktree[]> {
    if (input.includeWorktreeStatus !== true || !input.worktrees.length) return [...input.worktrees];
    const entries = await readWorktreeStatusEnrichmentForPaths({
        ...input,
        worktreePaths: input.worktrees.map(w => w.path),
        detail: 'summary',
    });
    const byPath = new Map(entries.map(e => [e.path, e]));
    return input.worktrees.map(w => {
        const facts = byPath.get(w.path);
        return { ...w, ...(facts?.changeCount !== undefined ? { changeCount: facts.changeCount } : {}),
            ...(facts?.lastActivityAt !== undefined ? { lastActivityAt: facts.lastActivityAt } : {}) };
    });
}
export type ReadWorktreeStatusEnrichmentForPathsInput = EnrichmentOptions & Readonly<{
    worktreePaths: ReadonlyArray<string>;
    detail?: WorktreeStatusEnrichmentDetail;
}>;

type SharedRepoEnrichmentCache = {
    remoteHeads?: Promise<ScmExecResult>;
    localDefaultRef?: Promise<string | null>;
    readonly basePatchIdsCache: Map<string, Set<string>>;
};

// ASCII bytes for `160000 ` (Git gitlink / submodule mode prefix in `git ls-files --stage -z`).
const SUBMODULE_STAGE_PREFIX = new Uint8Array([0x31, 0x36, 0x30, 0x30, 0x30, 0x30, 0x20]);

async function readHasSubmodules(path: string, timeoutMs: number): Promise<boolean | undefined> {
    let foundSubmodule = false;
    let consumerCalled = false;
    let matchIndex = 0;

    const scanChunk = (chunk: Uint8Array): 'continue' | 'stop' => {
        consumerCalled = true;
        for (let i = 0; i < chunk.length; i += 1) {
            const byte = chunk[i]!;
            if (byte === 0) {
                matchIndex = 0;
            } else if (matchIndex >= 0) {
                if (byte === SUBMODULE_STAGE_PREFIX[matchIndex]) {
                    matchIndex += 1;
                    if (matchIndex === SUBMODULE_STAGE_PREFIX.length) {
                        foundSubmodule = true;
                        return 'stop';
                    }
                } else {
                    matchIndex = -1;
                }
            }
        }
        return 'continue';
    };

    const result = await runScmCommand({
        bin: 'git',
        cwd: path,
        args: ['ls-files', '--stage', '-z'],
        timeoutMs,
        env: buildScmNonInteractiveEnv(),
        stdoutConsumer: scanChunk,
    });
    if (!result.success) return undefined;
    if (!foundSubmodule && !consumerCalled && result.stdout.length > 0) {
        scanChunk(Buffer.from(result.stdout, 'utf8'));
    }
    return foundSubmodule;
}

function resolveLastActivityAt(
    times: ReadonlyArray<number | undefined>,
    reflog: ScmExecResult,
): number | undefined {
    const knownTimes = times.filter((value): value is number => value !== undefined && Number.isFinite(value));
    if (reflog.success) {
        const value = /@\{(\d+)\}/u.exec(reflog.stdout);
        if (value) knownTimes.push(Number(value[1]) * 1000);
    }
    return knownTimes.length ? Math.max(...knownTimes) : undefined;
}

function parseAheadFromUpstreamTrack(track: string): number | null {
    const aheadMatch = /\bahead (\d+)\b/u.exec(track);
    if (aheadMatch) return Number(aheadMatch[1]);
    if (track === '' || /^\[behind \d+\]$/u.test(track)) return 0;
    return null;
}

export async function readWorktreeStatusEnrichmentForPaths(input: ReadWorktreeStatusEnrichmentForPathsInput): Promise<ScmWorktreeEnrichmentEntry[]> {
    const result: ScmWorktreeEnrichmentEntry[] = new Array(input.worktreePaths.length);
    let next = 0;
    const timeoutMs = Math.max(1, Math.floor(input.perCallTimeoutMs ?? DEFAULT_WORKTREE_STATUS_PER_CALL_TIMEOUT_MS));
    const count = Math.min(input.worktreePaths.length, Math.max(1, Math.floor(input.concurrency ?? DEFAULT_WORKTREE_STATUS_CONCURRENCY)));
    const detail: WorktreeStatusEnrichmentDetail = input.detail ?? 'full';
    const repoCacheByCommonDir = new Map<string, SharedRepoEnrichmentCache>();
    const getRepoCache = (commonDirPath: string): SharedRepoEnrichmentCache => {
        let entry = repoCacheByCommonDir.get(commonDirPath);
        if (!entry) {
            entry = { basePatchIdsCache: new Map<string, Set<string>>() };
            repoCacheByCommonDir.set(commonDirPath, entry);
        }
        return entry;
    };
    await Promise.all(Array.from({ length: count }, async () => {
        while (next < input.worktreePaths.length) {
            const index = next++;
            const path = input.worktreePaths[index]!;
            input.onPerWorktreeStart?.(path);
            try { result[index] = await readFacts(path, timeoutMs, getRepoCache, detail); }
            finally { input.onPerWorktreeFinish?.(path); }
        }
    }));
    return result;
}
async function readFacts(
    path: string,
    timeoutMs: number,
    getRepoCache: (commonDirPath: string) => SharedRepoEnrichmentCache,
    detail: WorktreeStatusEnrichmentDetail,
): Promise<ScmWorktreeEnrichmentEntry> {
    const facts: ScmWorktreeEnrichmentEntry = { path };
    const command = (args: string[]) => runScmCommand({ bin: 'git', cwd: path, args, timeoutMs, env: buildScmNonInteractiveEnv() });
    const full = detail === 'full';
    const [status, identity, hasSubmodules] = await Promise.all([
        command(['status', '--porcelain', '-z']),
        inspectGitCheckoutIdentity({ cwd: path }),
        full ? readHasSubmodules(path, timeoutMs) : Promise.resolve(undefined),
    ]);
    if (status.success) facts.changeCount = parseGitStatusPorcelainShortZ(status.stdout).length;
    if (hasSubmodules !== undefined) facts.hasSubmodules = hasSubmodules;
    if (!identity) return facts;

    const files = readRepositoryFileSystem();
    const addressedGitDirPath = files.commandPaths?.fromCommandPath(identity.gitDirPath) ?? identity.gitDirPath;
    const readActivityTimes = () => Promise.all(['HEAD', 'COMMIT_EDITMSG', 'ORIG_HEAD'].map(async name => {
        try {
            const info = await files.stat(join(addressedGitDirPath, name));
            return typeof info.mtimeMs === 'number' ? Math.floor(info.mtimeMs) : undefined;
        } catch { return undefined; }
    }));

    if (!full) {
        const [times, reflog] = await Promise.all([
            readActivityTimes(),
            command(['reflog', '-1', '--date=unix', '--format=%gD']),
        ]);
        const lastActivityAt = resolveLastActivityAt(times, reflog);
        if (lastActivityAt !== undefined) facts.lastActivityAt = lastActivityAt;
        return facts;
    }

    if (identity.headRevision) facts.headOid = identity.headRevision;
    const repoCache = getRepoCache(identity.commonDirPath);
    const remoteHeadsPromise = repoCache.remoteHeads ??= command(['for-each-ref', '--format=%(refname:short)%09%(symref:short)', 'refs/remotes/*/HEAD']);
    const [lockState, times, reflog, upstream, remoteHeads] = await Promise.all([
        files.readFile(join(addressedGitDirPath, 'locked')).then(
            (raw) => ({ isLocked: true as const, lockReason: Buffer.from(raw).toString('utf8').trim() }),
            (error: unknown) => (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'
                ? { isLocked: false as const }
                : null),
        ),
        readActivityTimes(),
        command(['reflog', '-1', '--date=unix', '--format=%gD']),
        identity.branchName ? command(['for-each-ref', '--format=%(upstream:short)%00%(upstream:track)', `refs/heads/${identity.branchName}`]) : Promise.resolve(null),
        remoteHeadsPromise,
    ]);
    if (lockState) {
        facts.isLocked = lockState.isLocked;
        if (lockState.isLocked) facts.lockReason = lockState.lockReason;
    }
    const lastActivityAt = resolveLastActivityAt(times, reflog);
    if (lastActivityAt !== undefined) facts.lastActivityAt = lastActivityAt;

    let aheadPromise: Promise<void> = Promise.resolve();
    if (upstream?.success || identity.branchName === null) {
        const [ref, track] = upstream?.stdout.trim().split('\0') ?? ['', ''];
        facts.upstream = ref || null;
        facts.upstreamGone = track?.includes('[gone]') ?? false;
        const trackedAhead = facts.upstream && !facts.upstreamGone && track !== undefined
            ? parseAheadFromUpstreamTrack(track)
            : null;
        if (trackedAhead !== null) {
            facts.ahead = trackedAhead;
        } else {
            aheadPromise = command(facts.upstream && !facts.upstreamGone
                ? ['rev-list', '--count', '@{upstream}..HEAD'] : ['rev-list', '--count', 'HEAD', '--not', '--remotes'])
                .then((ahead) => {
                    if (ahead.success && /^\d+$/u.test(ahead.stdout.trim())) facts.ahead = Number(ahead.stdout.trim());
                });
        }
    }

    const resolveMergeStatus = async (): Promise<void> => {
        const defaultInput = { remoteHeadRefsOutput: remoteHeads.stdout, remotes: [], upstreamRef: facts.upstream };
        let defaultRef = remoteHeads.success ? resolveGitDefaultRef(defaultInput) : null;
        if (remoteHeads.success && !defaultRef) {
            // A repository-local choice is evidence; ambient init defaults or the main
            // checkout's current branch do not establish this repository's default.
            const localDefaultRef = await (repoCache.localDefaultRef ??= (async () => {
                const configured = await command(['config', '--local', '--get', 'init.defaultBranch']);
                const branch = configured.success ? configured.stdout.trim() : '';
                if (!branch) return null;
                const candidateRef = `refs/heads/${branch}`;
                const verified = await command(['show-ref', '--verify', '--quiet', candidateRef]);
                return verified.success ? candidateRef : null;
            })());
            if (localDefaultRef) defaultRef = resolveGitDefaultRef({ ...defaultInput, localDefaultRef });
        }
        if (defaultRef) {
            const merged = await command(['merge-base', '--is-ancestor', 'HEAD', defaultRef]);
            if (!merged.timedOut && !merged.outputLimitExceeded && (merged.exitCode === 0 || merged.exitCode === 1)) {
                if (merged.exitCode === 0) {
                    facts.mergedIntoDefault = true;
                    facts.mergedByPatchId = false;
                    facts.mergeStatus = 'merged_ancestry';
                } else {
                    const patchIdMerged = await detectPatchIdMergedInBase({
                        cwd: path,
                        baseRef: defaultRef,
                        timeoutMs,
                        basePatchIdsCache: repoCache.basePatchIdsCache,
                    });
                    facts.mergedIntoDefault = patchIdMerged.mergedByPatchId;
                    facts.mergedByPatchId = patchIdMerged.mergedByPatchId;
                    facts.mergeStatus = patchIdMerged.mergeStatus;
                }
            }
        }
    };

    await Promise.all([aheadPromise, resolveMergeStatus()]);
    return facts;
}
