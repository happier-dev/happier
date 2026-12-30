import type { ScmWorktreeEnrichmentEntry } from '@happier-dev/plugin-sdk/scm';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';

import { toRepoRootLiteralPathspec } from '../literalPathspec.js';
import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { runScmCommand, type ScmExecResult } from '../runtime.js';
import { createPatchIdBaseReads, detectPatchIdMergedInBase } from './worktreePatchIdMerged.js';

/*
 * Reads that answer for every branch of one repository with a fixed number of Git processes.
 * Starting a process blocks the daemon in proportion to its memory, so work must not start
 * one per branch. Only a branch that may really have landed gets its own comparison.
 */

const BRANCH_COMPARE_CONCURRENCY = 6;
/** Keeps one argument list of object ids far below Windows' 32,767-character command line. */
const OBJECT_IDS_PER_COMMAND = 256;

type GitReadInput = Readonly<{ cwd: string; signal?: AbortSignal }>;

function completed(result: ScmExecResult): boolean {
    return result.success && !result.timedOut && !result.outputLimitExceeded;
}

/** Feeds each terminated record to `read`; latin1 keeps Git's filename bytes reversible. */
async function readGitRecords(
    input: GitReadInput & Readonly<{ args: string[]; stdin: string; separator: '\n' | '\0' }>,
    read: (record: string) => void,
): Promise<boolean> {
    let tail = '';
    let streamed = false;
    const consume = (chunk: Uint8Array): 'continue' => {
        streamed = true;
        const records = (tail + Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString('latin1')).split(input.separator);
        tail = records.pop()!;
        for (const record of records) read(record);
        return 'continue';
    };
    const result = await runScmCommand({ bin: 'git', cwd: input.cwd, args: input.args, stdin: input.stdin,
        signal: input.signal, env: buildScmNonInteractiveEnv(), stdoutConsumer: consume });
    if (!completed(result)) return false;
    // A host without incremental reads returns the whole output instead.
    if (!streamed && result.stdout.length > 0) consume(Buffer.from(result.stdout, 'utf8'));
    return true;
}

export type GitCommitReach = Readonly<{
    /** Commits of this head that the excluded refs do not contain. */
    commits: number;
    /** Excluded commits its own commits are built on; a single one is the merge base. */
    boundary: readonly string[];
    hasMergeCommit: boolean;
}>;

/**
 * `rev-list --count <head> --not <refs>` and its merge base for many heads in one walk: every
 * commit passes the set of heads that contain it on to its parents.
 */
export async function readGitCommitReach(input: GitReadInput & Readonly<{
    heads: Iterable<string>;
    notReachableFrom: readonly string[];
}>): Promise<ReadonlyMap<string, GitCommitReach> | null> {
    const heads = [...new Set(input.heads)];
    if (heads.length === 0) return new Map();
    const containedBy = new Map(heads.map((head, index) => [head, 1n << BigInt(index)]));
    const commitsByHeads = new Map<bigint, number>();
    let headsWithMergeCommit = 0n;
    const complete = await readGitRecords({ ...input, separator: '\n', stdin: `${heads.join('\n')}\n`,
        args: ['rev-list', '--topo-order', '--parents', '--stdin', '--not', ...input.notReachableFrom] }, record => {
        const [commit, ...parents] = record.split(' ');
        const set = containedBy.get(commit!) ?? 0n;
        containedBy.delete(commit!);
        commitsByHeads.set(set, (commitsByHeads.get(set) ?? 0) + 1);
        if (parents.length > 1) headsWithMergeCommit |= set;
        for (const parent of parents) containedBy.set(parent, (containedBy.get(parent) ?? 0n) | set);
    });
    if (!complete) return null;
    return new Map(heads.map((head, index) => {
        const bit = 1n << BigInt(index);
        let commits = 0;
        for (const [set, count] of commitsByHeads) if (set & bit) commits += count;
        // Whatever was never listed is contained in the excluded refs.
        const boundary = [...containedBy].flatMap(([commit, set]) => set & bit ? [commit] : []);
        return [head, { commits, boundary, hasMergeCommit: (headsWithMergeCommit & bit) !== 0n }];
    }));
}

export type GitBranchIntegration = Readonly<{
    mergeStatus: NonNullable<ScmWorktreeEnrichmentEntry['mergeStatus']>;
    /** A Git read failed or was cut short, so "unmerged" is only the safe default. */
    incomplete?: true;
}>;

/** Completed answers of one repository read, shared by its worktree and branch facts. */
export type GitBranchIntegrationObservations = Map<string, GitBranchIntegration>;

const UNMERGED: GitBranchIntegration = Object.freeze({ mergeStatus: 'unmerged' });
const UNMERGED_INCOMPLETE: GitBranchIntegration = Object.freeze({ mergeStatus: 'unmerged', incomplete: true });
const MERGED_ANCESTRY: GitBranchIntegration = Object.freeze({ mergeStatus: 'merged_ancestry' });

type BranchRange = Readonly<{ head: string; mergeBase: string; hasMergeCommit: boolean }>;
type BranchChanges = { branch: string[]; tip: string[] };

/** Paths each whole branch and its last commit change. */
async function readBranchChanges(input: GitReadInput, branches: readonly Pick<BranchRange, 'head' | 'mergeBase'>[]): Promise<readonly BranchChanges[] | null> {
    const changes = branches.map((): BranchChanges => ({ branch: [], tip: [] }));
    // The second form replaces the commit's parents for the rest of the process, so it comes last.
    const stdin = branches.map(({ head, mergeBase }) => `${head}\n${head} ${mergeBase}\n`).join('');
    let header = -1;
    let isPath = false;
    const complete = await readGitRecords({ ...input, separator: '\0', stdin,
        args: ['diff-tree', '--stdin', '-r', '--no-renames', '--raw', '--always', '-z'] }, record => {
        if (isPath) {
            const entry = changes[header >> 1]!;
            (header % 2 === 0 ? entry.tip : entry.branch).push(record);
            isPath = false;
        } else if (record.startsWith(':')) {
            isPath = true;
        } else {
            header += 1;
        }
    });
    return complete && header === branches.length * 2 - 1 ? changes : null;
}

/** A commit every given merge base contains, or null when their histories share none. */
async function readCommonAncestor(input: GitReadInput, commits: readonly string[]): Promise<string | null> {
    const remaining = [...new Set(commits)];
    let common = remaining.shift()!;
    while (remaining.length > 0) {
        const result = await runScmCommand({ bin: 'git', cwd: input.cwd, signal: input.signal, env: buildScmNonInteractiveEnv(),
            args: ['merge-base', '--octopus', common, ...remaining.splice(0, OBJECT_IDS_PER_COMMAND)] });
        if (!completed(result) || !result.stdout.trim()) return null;
        common = result.stdout.trim();
    }
    return common;
}

/** One path Git can match literally from stdin, or null when none survives that text form. */
function readAnchor(paths: readonly string[]): string | null {
    for (const path of paths) {
        const decoded = Buffer.from(path, 'latin1').toString('utf8');
        if (!decoded.includes('\n') && Buffer.from(decoded, 'utf8').toString('latin1') === path) return toRepoRootLiteralPathspec(decoded);
    }
    return null;
}

// Sorted, because `diff.orderFile` reorders `git log` but not `git diff-tree`.
const pathSetKey = (paths: readonly string[]): string => [...paths].sort().join('\0');

/** Of the given path sets, those that some single commit on the base changed exactly. */
async function readPathSetsChangedByOneCommit(
    input: GitReadInput & Readonly<{ baseRefs: readonly string[] }>,
    pathSets: readonly (readonly string[])[],
    mergeBases: readonly string[],
): Promise<ReadonlySet<string> | null> {
    const wanted = new Map(pathSets.map(paths => [pathSetKey(paths), paths.length]));
    const found = new Set<string>();
    if (wanted.size === 0) return found;
    const longest = Math.max(...wanted.values());
    const anchors = new Set(pathSets.map(readAnchor));
    const common = await readCommonAncestor(input, mergeBases);
    let commit: string | undefined;
    let paths: string[] = [];
    const settle = () => {
        const key = pathSetKey(paths);
        if (commit !== undefined && wanted.has(key)) found.add(key);
    };
    const complete = await readGitRecords({ ...input, separator: '\0',
        stdin: [...input.baseRefs, ...(common ? [`^${common}`] : []), '--',
            // One path that cannot be expressed means walking metadata without a path limit.
            ...(anchors.has(null) ? [] : anchors), ''].join('\n'),
        args: ['log', '--no-follow', '--no-show-signature', '--full-history', '--no-merges', '--no-renames',
            '--full-diff', '--name-only', '-z', '--format=%x00%H', '--stdin'] }, record => {
        if (record === '') {
            settle();
            commit = undefined;
            paths = [];
        } else if (commit === undefined) {
            commit = record;
        } else if (paths.length <= longest) {
            // Git adds one newline before the first filename of each commit.
            paths.push(paths.length === 0 ? record.slice(1) : record);
        }
    });
    settle();
    return complete ? found : null;
}

/**
 * Exclude a set of possible bases in one observation when they share the same exact range.
 * A matching path set is only a prerequisite; each base still needs its own patch proof.
 */
export async function mayAnyGitBaseContainEquivalentPatch(input: GitReadInput & Readonly<{
    head: string;
    baseTips: readonly string[];
}>): Promise<boolean> {
    const reach = await readGitCommitReach({ ...input, heads: input.baseTips, notReachableFrom: [input.head] });
    if (!reach) return true;
    const diverged = [...reach].filter(([, facts]) => facts.commits > 0);
    if (diverged.length === 0) return false;
    const mergeBase = diverged[0]![1].boundary[0];
    if (!mergeBase || diverged.some(([, { boundary }]) => boundary.length !== 1 || boundary[0] !== mergeBase)) {
        return true;
    }
    const changes = await readBranchChanges(input, [{ head: input.head, mergeBase }]);
    const change = changes?.[0];
    // An empty tip cannot rule out a rebase using path-set evidence.
    if (!change || change.tip.length === 0) return true;
    const candidates = await readPathSetsChangedByOneCommit({ ...input, baseRefs: diverged.map(([base]) => base) },
        [change.branch, change.tip].filter(paths => paths.length > 0), [mergeBase]);
    return !candidates || candidates.size > 0;
}

/**
 * Whether each head has landed in `baseRef`, by ancestry or by an equivalent patch. A head
 * missing from the result has no answer.
 *
 * An equivalent patch changes exactly the same paths. So the patches themselves are only
 * compared for a branch whose paths, or whose last commit's paths, one base commit also changed.
 */
async function readGitBranchIntegrations(input: GitReadInput & Readonly<{
    baseRef: string;
    heads: Iterable<string>;
}>): Promise<ReadonlyMap<string, GitBranchIntegration>> {
    const integrations = new Map<string, GitBranchIntegration>();
    const reach = await readGitCommitReach({ ...input, notReachableFrom: [input.baseRef] });
    if (!reach) return integrations;
    const ranges = await mapWithConcurrency([...reach], BRANCH_COMPARE_CONCURRENCY,
        async ([head, { commits, boundary, hasMergeCommit }]): Promise<BranchRange | null> => {
            if (commits === 0 || boundary.length === 0) {
                // Unrelated histories share no commit, so there is no branch patch to compare.
                integrations.set(head, commits === 0 ? MERGED_ANCESTRY : UNMERGED);
                return null;
            }
            if (boundary.length === 1) return { head, mergeBase: boundary[0]!, hasMergeCommit };
            // The branch merged its base in, so only Git's own ancestry picks among the candidates.
            const result = await runScmCommand({ bin: 'git', cwd: input.cwd, signal: input.signal, env: buildScmNonInteractiveEnv(),
                args: ['merge-base', input.baseRef, head] });
            const mergeBase = completed(result) ? result.stdout.trim() : '';
            if (mergeBase) return { head, mergeBase, hasMergeCommit };
            integrations.set(head, UNMERGED_INCOMPLETE);
            return null;
        });
    const branches = ranges.filter(range => range !== null);
    if (branches.length === 0) return integrations;

    const changes = await readBranchChanges(input, branches);
    const landed = changes && await readPathSetsChangedByOneCommit({ ...input, baseRefs: [input.baseRef] },
        changes.flatMap(({ branch, tip }) => [branch, tip]).filter(paths => paths.length > 0),
        branches.map(({ mergeBase }) => mergeBase));
    const baseReads = createPatchIdBaseReads();
    await mapWithConcurrency([...branches.entries()], BRANCH_COMPARE_CONCURRENCY, async ([index, { head, mergeBase, hasMergeCommit }]) => {
        if (!changes || !landed) {
            integrations.set(head, UNMERGED_INCOMPLETE);
            return;
        }
        const { branch, tip } = changes[index]!;
        // `git cherry` can only prove a branch without merge commits; an empty commit has no paths to compare.
        const maybeRebased = !hasMergeCommit && (tip.length === 0 || landed.has(pathSetKey(tip)));
        if (!maybeRebased && !landed.has(pathSetKey(branch))) {
            integrations.set(head, UNMERGED);
            return;
        }
        const { mergeStatus, incomplete } = await detectPatchIdMergedInBase({ cwd: input.cwd, baseRef: input.baseRef,
            headRef: head, mergeBase, branchEvidence: { changedPaths: branch, hasMergeCommit }, signal: input.signal, baseReads });
        integrations.set(head, incomplete ? UNMERGED_INCOMPLETE : { mergeStatus });
    });
    return integrations;
}

const observationKey = (baseRef: string, head: string): string => `${baseRef}\0${head}`;

/** Asks Git only about heads this repository read has no completed answer for. */
export async function observeGitBranchIntegrations(input: GitReadInput & Readonly<{
    baseRef: string;
    heads: Iterable<string>;
    observations?: GitBranchIntegrationObservations;
}>): Promise<ReadonlyMap<string, GitBranchIntegration>> {
    const heads = [...new Set(input.heads)];
    const known = new Map(heads.flatMap(head => {
        const integration = input.observations?.get(observationKey(input.baseRef, head));
        return integration ? [[head, integration] as const] : [];
    }));
    const read = await readGitBranchIntegrations({ ...input, heads: heads.filter(head => !known.has(head)) });
    for (const [head, integration] of read) {
        known.set(head, integration);
        if (!integration.incomplete) input.observations?.set(observationKey(input.baseRef, head), integration);
    }
    return known;
}
