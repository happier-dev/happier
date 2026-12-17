import { readRepositoryFileSystem } from './repositoryFileSystem.js';
import { join } from 'node:path';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { GIT_WORKTREE_CHANGES_STATUS_ARGS } from '@happier-dev/plugin-sdk/scm/git';
import type { ScmWorktree, ScmWorktreeEnrichmentEntry } from '@happier-dev/plugin-sdk/scm';
import { runScmCommand, type ScmExecResult } from './runtime.js';
import { createGitWorktreeBranchConfigReader, inspectGitCheckoutIdentity, type GitCheckoutIdentity } from './checkoutIdentity.js';
import { parseGitStatusPorcelainV2Z } from './statusParser.js';
import { countGitStatusChanges, GIT_WORKTREE_OWN_CHANGES_STATUS_ARGS, listUntrackedParentDirectories } from './worktreeChangeCount.js';
import { resolveGitDefaultRef } from './statusSnapshot.js';
import { buildScmNonInteractiveEnv } from './providers/shared/nonInteractiveEnv.js';
import { observeGitBranchIntegrations, readGitCommitReach, type GitBranchIntegrationObservations } from './operations/branchIntegration.js';

export const DEFAULT_WORKTREE_STATUS_CONCURRENCY = 8;
export const DEFAULT_WORKTREE_STATUS_PER_CALL_TIMEOUT_MS = 1500;
export type WorktreeStatusEnrichmentDetail = 'summary' | 'full';
type EnrichmentOptions = Readonly<{
    concurrency?: number;
    perCallTimeoutMs?: number;
}>;
/**
 * Identifies many checkouts at once, by requested path; a missing one is inspected on its own.
 * It runs after the status reads, so work committed during them shows up as a newer commit
 * instead of disappearing between a clean status and an old commit.
 */
export type ReadCheckoutIdentities = () => Promise<ReadonlyMap<string, GitCheckoutIdentity>>;
export type EnrichGitWorktreesWithStatusInput = EnrichmentOptions & Readonly<{
    worktrees: ReadonlyArray<ScmWorktree>; includeWorktreeStatus: boolean | undefined;
    readIdentities?: ReadCheckoutIdentities;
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
    readIdentities?: ReadCheckoutIdentities;
    /** Receives each worktree's complete listing (`GIT_WORKTREE_CHANGES_STATUS_ARGS`), for a reader that needs every untracked file. */
    completeStatuses?: Map<string, string>;
    /** Receives each completed merge check for the repository's other readers. */
    integrations?: GitBranchIntegrationObservations;
    readBranchConfig?: ReturnType<typeof createGitWorktreeBranchConfigReader>;
    /** Statuses the host already read with `GIT_WORKTREE_CHANGES_STATUS_ARGS`, by worktree path. */
    listedStatuses?: ReadonlyMap<string, string>;
}>;

// ASCII bytes for `160000 ` (Git gitlink / submodule mode prefix in `git ls-files --stage -z`).
const SUBMODULE_STAGE_PREFIX = Buffer.from('160000 ', 'latin1');
const TAB = 0x09;

type IndexFacts = Readonly<{ hasSubmodules: boolean; trackedDirectories: ReadonlySet<string> }>;

/**
 * Whether the index has a submodule, and which of `directories` have tracked files inside.
 * It stops reading once both are answered.
 */
async function readIndexFacts(path: string, timeoutMs: number, directories: ReadonlySet<string>): Promise<IndexFacts | undefined> {
    let hasSubmodules = false;
    const unanswered = new Set(directories);
    const trackedDirectories = new Set<string>();
    let consumerCalled = false;
    let partial: Buffer | null = null;
    const readRecord = (record: Buffer) => {
        if (!hasSubmodules && record.subarray(0, SUBMODULE_STAGE_PREFIX.length).equals(SUBMODULE_STAGE_PREFIX)) hasSubmodules = true;
        if (unanswered.size === 0) return;
        const tab = record.indexOf(TAB);
        if (tab < 0) return;
        const file = record.subarray(tab + 1).toString('utf8');
        for (let slash = file.indexOf('/'); slash > 0; slash = file.indexOf('/', slash + 1)) {
            const directory = file.slice(0, slash);
            if (unanswered.delete(directory)) trackedDirectories.add(directory);
        }
    };
    const scanChunk = (chunk: Uint8Array): 'continue' | 'stop' => {
        consumerCalled = true;
        let data = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        if (partial) { data = Buffer.concat([partial, data]); partial = null; }
        let start = 0;
        for (let end = data.indexOf(0, start); end >= 0; end = data.indexOf(0, start)) {
            readRecord(data.subarray(start, end));
            start = end + 1;
            if (hasSubmodules && unanswered.size === 0) return 'stop';
        }
        if (start < data.length) partial = Buffer.from(data.subarray(start));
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
    if (!consumerCalled && result.stdout.length > 0) scanChunk(Buffer.from(result.stdout, 'utf8'));
    return { hasSubmodules, trackedDirectories };
}

async function readLastReflogTime(gitDirPath: string, command: (args: string[]) => Promise<ScmExecResult>): Promise<number | undefined> {
    const files = readRepositoryFileSystem();
    try {
        const log = Buffer.from(await files.readFile(join(gitDirPath, 'logs', 'HEAD'))).toString('latin1').trimEnd();
        const entry = /> (\d+) [+-]\d{4}(?:\t|$)/u.exec(log.slice(log.lastIndexOf('\n') + 1));
        if (entry) return Number(entry[1]) * 1000;
    } catch { /* Git keeps this log elsewhere, or keeps none. */ }
    const reflog = await command(['reflog', '-1', '--date=unix', '--format=%gD']);
    const entry = reflog.success ? /@\{(\d+)\}/u.exec(reflog.stdout) : null;
    return entry ? Number(entry[1]) * 1000 : undefined;
}

function parseAheadFromUpstreamTrack(track: string): number | null {
    const aheadMatch = /\bahead (\d+)\b/u.exec(track);
    if (aheadMatch) return Number(aheadMatch[1]);
    if (track === '' || /^\[behind \d+\]$/u.test(track)) return 0;
    return null;
}

type WorktreeRead = Readonly<{ facts: ScmWorktreeEnrichmentEntry; identity: GitCheckoutIdentity | null }>;

export async function readWorktreeStatusEnrichmentForPaths(input: ReadWorktreeStatusEnrichmentForPathsInput): Promise<ScmWorktreeEnrichmentEntry[]> {
    const timeoutMs = Math.max(1, Math.floor(input.perCallTimeoutMs ?? DEFAULT_WORKTREE_STATUS_PER_CALL_TIMEOUT_MS));
    const concurrency = input.concurrency ?? DEFAULT_WORKTREE_STATUS_CONCURRENCY;
    const detail: WorktreeStatusEnrichmentDetail = input.detail ?? 'full';
    const statuses = await mapWithConcurrency(input.worktreePaths, concurrency, path =>
        readWorktreeStatus(path, timeoutMs, detail, input.completeStatuses, input.listedStatuses?.get(path)));
    const identities = await input.readIdentities?.();
    const reads = await mapWithConcurrency(statuses, concurrency, async (facts): Promise<WorktreeRead> => {
        const identity = identities?.get(facts.path) ?? await inspectGitCheckoutIdentity({ cwd: facts.path });
        if (identity) await readCheckoutActivity(facts, identity, timeoutMs, detail);
        return { facts, identity };
    });
    if (detail === 'full') {
        const readsByRepository = new Map<string, IdentifiedWorktreeRead[]>();
        for (const { facts, identity } of reads) {
            if (!identity) continue;
            const repository = readsByRepository.get(identity.commonDirPath) ?? [];
            repository.push({ facts, identity });
            readsByRepository.set(identity.commonDirPath, repository);
        }
        const readBranchConfig = input.readBranchConfig ?? createGitWorktreeBranchConfigReader();
        await Promise.all([...readsByRepository.values()].map(repository =>
            readBranchFacts(repository, timeoutMs, input.integrations, readBranchConfig)));
    }
    return reads.map(({ facts }) => facts);
}

/** Facts only the worktree's own files and index can answer. */
async function readWorktreeStatus(
    path: string,
    timeoutMs: number,
    detail: WorktreeStatusEnrichmentDetail,
    completeStatuses: Map<string, string> | undefined,
    listedStatus: string | undefined,
): Promise<ScmWorktreeEnrichmentEntry> {
    const facts: ScmWorktreeEnrichmentEntry = { path };
    const command = (args: readonly string[]) => runScmCommand({ bin: 'git', cwd: path, args: [...args], timeoutMs, env: buildScmNonInteractiveEnv() });
    // A complete listing names every untracked file: the host's, or our own when loss facts need one.
    // The index then says which of their directories Git lists once.
    const listing = listedStatus ?? (completeStatuses
        ? await command(GIT_WORKTREE_CHANGES_STATUS_ARGS).then(status => (status.success ? status.stdout : undefined)) : undefined);
    if (listing !== undefined) completeStatuses?.set(path, listing);
    const listed = listing === undefined ? undefined : parseGitStatusPorcelainV2Z(listing);
    const directories = listed ? listUntrackedParentDirectories(listed) : new Set<string>();
    const [own, index] = await Promise.all([
        listed ? undefined : command(GIT_WORKTREE_OWN_CHANGES_STATUS_ARGS),
        detail === 'full' || directories.size > 0 ? readIndexFacts(path, timeoutMs, directories) : undefined,
    ]);
    // With no untracked directories, every listed path is its own entry and the index has nothing to decide.
    if (listed && (directories.size === 0 || index)) {
        facts.changeCount = countGitStatusChanges(listed, directory => index?.trackedDirectories.has(directory) ?? false);
    }
    if (own?.success) facts.changeCount = countGitStatusChanges(parseGitStatusPorcelainV2Z(own.stdout));
    if (detail === 'full' && index) facts.hasSubmodules = index.hasSubmodules;
    return facts;
}

/** Adds the lock and last activity Git keeps in the checkout's own administration files. */
async function readCheckoutActivity(
    facts: ScmWorktreeEnrichmentEntry,
    identity: GitCheckoutIdentity,
    timeoutMs: number,
    detail: WorktreeStatusEnrichmentDetail,
): Promise<void> {
    const command = (args: string[]) => runScmCommand({ bin: 'git', cwd: facts.path, args, timeoutMs, env: buildScmNonInteractiveEnv() });
    const full = detail === 'full';
    const files = readRepositoryFileSystem();
    const addressedGitDirPath = files.commandPaths?.fromCommandPath(identity.gitDirPath) ?? identity.gitDirPath;
    const [lockState, times] = await Promise.all([
        full ? files.readFile(join(addressedGitDirPath, 'locked')).then(
            (raw) => ({ isLocked: true as const, lockReason: Buffer.from(raw).toString('utf8').trim() }),
            (error: unknown) => (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'
                ? { isLocked: false as const }
                : null),
        ) : null,
        Promise.all([
            ...['HEAD', 'COMMIT_EDITMSG', 'ORIG_HEAD'].map(async name => {
                try {
                    const info = await files.stat(join(addressedGitDirPath, name));
                    return typeof info.mtimeMs === 'number' ? Math.floor(info.mtimeMs) : undefined;
                } catch { return undefined; }
            }),
            readLastReflogTime(addressedGitDirPath, command),
        ]),
    ]);
    if (lockState) {
        facts.isLocked = lockState.isLocked;
        if (lockState.isLocked) facts.lockReason = lockState.lockReason;
    }
    const knownTimes = times.filter((value): value is number => value !== undefined && Number.isFinite(value));
    if (knownTimes.length) facts.lastActivityAt = Math.max(...knownTimes);
    if (full && identity.headRevision) facts.headOid = identity.headRevision;
}

type IdentifiedWorktreeRead = Readonly<{ facts: ScmWorktreeEnrichmentEntry; identity: GitCheckoutIdentity }>;

/** Upstream, ahead and merge facts of one repository's worktrees, answered together. */
async function readBranchFacts(
    reads: readonly IdentifiedWorktreeRead[],
    timeoutMs: number,
    integrations: GitBranchIntegrationObservations | undefined,
    readBranchConfig: ReturnType<typeof createGitWorktreeBranchConfigReader>,
): Promise<void> {
    const cwd = reads[0]!.facts.path;
    const run = (path: string, args: string[], limit?: number) => runScmCommand({ bin: 'git', cwd: path, args,
        timeoutMs: limit, env: buildScmNonInteractiveEnv() });
    // A checkout with its own branch configuration reads its branch from its own path; the others share
    // one read from a checkout without any.
    const ownConfig = await Promise.all(reads.map(({ facts, identity }) => readBranchConfig(facts.path, identity)));
    const sharedReads = reads.filter((_, index) => !ownConfig[index]);
    const readUpstreams = (path: string, branchRefs: readonly string[]) => (branchRefs.length === 0 ? null
        : run(path, ['for-each-ref', '--format=%(refname)%00%(upstream:short)%00%(upstream:track)', ...branchRefs]).then(result =>
            (result.success ? new Map(result.stdout.split('\n').filter(Boolean).map(line => {
                const [ref = '', upstream = '', track = ''] = line.split('\0');
                return [ref, { upstream, track }] as const;
            })) : null)));
    const branchRefsOf = (group: readonly IdentifiedWorktreeRead[]) =>
        [...new Set(group.flatMap(({ identity }) => identity.branchName ? [`refs/heads/${identity.branchName}`] : []))];
    const [shared, own, remoteHeads] = await Promise.all([
        sharedReads.length > 0 ? readUpstreams(sharedReads[0]!.facts.path, branchRefsOf(sharedReads)) : null,
        Promise.all(reads.map((read, index) => (ownConfig[index] ? readUpstreams(read.facts.path, branchRefsOf([read])) : null))),
        run(cwd, ['for-each-ref', '--format=%(refname:short)%09%(symref:short)', 'refs/remotes/*/HEAD'], timeoutMs),
    ]);
    const withoutUpstream: IdentifiedWorktreeRead[] = [];
    const unknownTrack: IdentifiedWorktreeRead[] = [];
    for (const [index, read] of reads.entries()) {
        const { facts, identity } = read;
        const upstreamByRef = ownConfig[index] ? own[index] : shared;
        if (identity.branchName && !upstreamByRef) continue;
        const { upstream = '', track = '' } = (identity.branchName && upstreamByRef?.get(`refs/heads/${identity.branchName}`)) || {};
        facts.upstream = upstream || null;
        facts.upstreamGone = track.includes('[gone]');
        const ahead = upstream ? parseAheadFromUpstreamTrack(track) : null;
        if (!upstream || facts.upstreamGone) withoutUpstream.push(read);
        else if (ahead === null) unknownTrack.push(read);
        else facts.ahead = ahead;
    }

    const readUnpushed = async (): Promise<void> => {
        const reach = await readGitCommitReach({ cwd, notReachableFrom: ['--remotes'],
            heads: withoutUpstream.flatMap(({ identity }) => identity.headRevision ? [identity.headRevision] : []) });
        for (const { facts, identity } of withoutUpstream) {
            const commits = identity.headRevision ? reach?.get(identity.headRevision)?.commits : undefined;
            if (commits !== undefined) facts.ahead = commits;
        }
    };
    const readUnknownTrack = () => Promise.all(unknownTrack.map(async ({ facts }) => {
        const ahead = await run(facts.path, ['rev-list', '--count', '@{upstream}..HEAD'], timeoutMs);
        if (ahead.success && /^\d+$/u.test(ahead.stdout.trim())) facts.ahead = Number(ahead.stdout.trim());
    }));
    const readIntegration = async (): Promise<void> => {
        if (!remoteHeads.success) return;
        const defaultInput = (read: IdentifiedWorktreeRead) => ({ remoteHeadRefsOutput: remoteHeads.stdout, remotes: [], upstreamRef: read.facts.upstream });
        let localDefaultRef: string | null = null;
        if (!resolveGitDefaultRef(defaultInput(reads[0]!))) {
            // A repository-local choice is evidence; ambient init defaults or the main
            // checkout's current branch do not establish this repository's default.
            const configured = await run(cwd, ['config', '--local', '--get', 'init.defaultBranch'], timeoutMs);
            const branch = configured.success ? configured.stdout.trim() : '';
            const candidateRef = `refs/heads/${branch}`;
            if (branch && (await run(cwd, ['show-ref', '--verify', '--quiet', candidateRef], timeoutMs)).success) localDefaultRef = candidateRef;
        }
        const readsByDefaultRef = new Map<string, IdentifiedWorktreeRead[]>();
        for (const read of reads) {
            const defaultRef = resolveGitDefaultRef({ ...defaultInput(read), localDefaultRef });
            if (defaultRef && read.identity.headRevision) {
                readsByDefaultRef.set(defaultRef, [...readsByDefaultRef.get(defaultRef) ?? [], read]);
            }
        }
        await Promise.all([...readsByDefaultRef].map(async ([baseRef, group]) => {
            const observed = await observeGitBranchIntegrations({ cwd, baseRef, observations: integrations,
                heads: group.map(({ identity }) => identity.headRevision!) });
            for (const { facts, identity } of group) {
                const mergeStatus = observed.get(identity.headRevision!)?.mergeStatus;
                if (!mergeStatus) continue;
                facts.mergedIntoDefault = mergeStatus !== 'unmerged';
                facts.mergedByPatchId = mergeStatus === 'merged_patch_id';
                facts.mergeStatus = mergeStatus;
            }
        }));
    };
    await Promise.all([readUnpushed(), readUnknownTrack(), readIntegration()]);
}
