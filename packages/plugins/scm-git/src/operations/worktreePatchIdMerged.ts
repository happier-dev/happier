import type { ScmWorktreeEnrichmentEntry } from '@happier-dev/plugin-sdk/scm';

import { toRepoRootLiteralPathspec } from '../literalPathspec.js';
import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { runGitPatchId, runScmCommand, type ScmExecResult } from '../runtime.js';

export type PatchIdMergedDetectionResult = Readonly<{
    mergedByPatchId: boolean;
    mergeStatus: Exclude<ScmWorktreeEnrichmentEntry['mergeStatus'], 'merged_ancestry' | undefined>;
    /** A Git read failed or was cut short, so "unmerged" is only the safe default. */
    incomplete?: true;
}>;

const UNMERGED: PatchIdMergedDetectionResult = Object.freeze({
    mergedByPatchId: false,
    mergeStatus: 'unmerged',
});

const UNMERGED_INCOMPLETE: PatchIdMergedDetectionResult = Object.freeze({ ...UNMERGED, incomplete: true });

const MERGED_BY_PATCH_ID: PatchIdMergedDetectionResult = Object.freeze({
    mergedByPatchId: true,
    mergeStatus: 'merged_patch_id',
});

const VALID_PATCH_ID_RE = /^[0-9a-f]{40,64}$/iu;
const ZERO_PATCH_ID_RE = /^0+$/u;

function parseSinglePatchId(stdout: string): string | null {
    const firstLine = stdout.split(/\r?\n/u).map((line) => line.trim()).find(Boolean);
    if (!firstLine) return null;
    const token = firstLine.split(/\s+/u)[0] ?? '';
    if (!VALID_PATCH_ID_RE.test(token) || ZERO_PATCH_ID_RE.test(token)) return null;
    return token.toLowerCase();
}

function nulRecords(read: (record: string) => void): (chunk: Uint8Array) => 'continue' {
    let tail = '';
    return chunk => {
        // Keep Git's filename bytes reversible, including names with invalid UTF-8.
        const records = (tail + Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString('latin1')).split('\0');
        tail = records.pop()!;
        for (const record of records) read(record);
        return 'continue';
    };
}

function commandSucceeded(result: ScmExecResult): boolean {
    return result.success && !result.timedOut && !result.outputLimitExceeded;
}

const PATCH_FLAGS = ['--no-color', '--no-ext-diff'];

type ReadNames = (args: string[], read: (record: string) => void) => Promise<ScmExecResult>;

function literalAnchor(path: string): string | undefined {
    const decoded = Buffer.from(path, 'latin1').toString('utf8');
    // Node's argv cannot express invalid UTF-8. Metadata still has the original bytes.
    return Buffer.from(decoded, 'utf8').toString('latin1') === path ? toRepoRootLiteralPathspec(decoded) : undefined;
}

async function readCommitPaths(
    readNames: ReadNames,
    range: string,
    anchors: readonly string[],
    onCommit: (commit: string, paths: readonly string[]) => void,
): Promise<boolean> {
    let commit: string | undefined;
    let paths: string[] = [];
    const result = await readNames([
        'log', '--no-follow', '--no-show-signature',
        '--full-history', '--no-merges', '--no-renames', '--full-diff', '--name-only', '-z',
        '--format=%x00%H', range, '--', ...anchors,
    ], record => {
        if (record === '') {
            if (commit) onCommit(commit, paths);
            commit = undefined;
            paths = [];
        } else if (commit === undefined) {
            commit = record;
        } else {
            // Git adds one newline before the first filename of each commit.
            paths.push(paths.length === 0 ? record.slice(1) : record);
        }
    });
    if (!commandSucceeded(result)) return false;
    if (commit) onCommit(commit, paths);
    return true;
}

function pathSetKey(paths: readonly string[]): string {
    return [...paths].sort().join('\0');
}

type PatchIds = ReadonlyMap<string, string>;
type ReadPatchIds = (commits: readonly string[]) => Promise<PatchIds | null>;

function shareRead<T>(reads: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> {
    const existing = reads.get(key);
    if (existing) return existing;
    const pending = read();
    reads.set(key, pending);
    return pending;
}

/** One comparison batch owns these reads, including results Git is still producing. */
export function createPatchIdBaseReads() {
    const metadata = new Map<string, Promise<ReadonlyMap<string, string> | null>>();
    const patches = new Map<string, Promise<PatchIds | null>>();
    return {
        candidates(readNames: ReadNames, range: string, anchors: readonly string[], wantedPaths: ReadonlySet<string>) {
            const orderedAnchors = [...anchors].sort();
            const key = JSON.stringify([range, orderedAnchors, [...wantedPaths].sort()]);
            return shareRead(metadata, key, async () => {
                const candidates = new Map<string, string>();
                const complete = await readCommitPaths(readNames, range, orderedAnchors, (commit, paths) => {
                    const pathKey = pathSetKey(paths);
                    if (wantedPaths.has(pathKey)) candidates.set(commit, pathKey);
                });
                return complete ? candidates : null;
            });
        },
        async patchIds(readPatchIds: ReadPatchIds, baseCommits: Iterable<string>, branchCommits: readonly string[] = []) {
            const commits = [...baseCommits].sort();
            const unread = commits.filter(commit => !patches.has(commit));
            // The first comparison reads its branch and uncached base patches in one Git pipeline.
            const ownRead = unread.length || branchCommits.length
                ? readPatchIds([...branchCommits, ...unread]).then(result => {
                    if (!result) for (const commit of unread) patches.delete(commit);
                    return result;
                })
                : undefined;
            for (const commit of unread) patches.set(commit, ownRead!);
            const reads = commits.map(commit => patches.get(commit)!);

            const own = await ownRead;
            if (own === null) return null;
            const patchIds = new Map(own);
            const unavailable: string[] = [];
            for (const [index, result] of (await Promise.all(reads)).entries()) {
                const commit = commits[index]!;
                if (!result) unavailable.push(commit);
                else {
                    const id = result.get(commit);
                    if (id !== undefined) patchIds.set(commit, id);
                }
            }
            if (unavailable.length) {
                // A failed mixed read may be specific to the other branch. Make this
                // comparison's own request for the base patches it couldn't borrow.
                const recovered = await readPatchIds(unavailable);
                if (!recovered) return null;
                for (const [commit, id] of recovered) patchIds.set(commit, id);
            }
            return patchIds;
        },
    };
}

async function matchesRebasedCommits(
    readNames: ReadNames,
    readPatchIds: ReadPatchIds,
    baseReads: ReturnType<typeof createPatchIdBaseReads>,
    branchRange: string,
    baseRange: string,
    cherryCandidates: ReadonlySet<string>,
): Promise<boolean | undefined> {
    const branchPaths = new Map<string, string>();
    const anchors = new Set<string>();
    let canFilterBase = true;
    const readBranch = await readCommitPaths(readNames, branchRange, [], (commit, paths) => {
        branchPaths.set(commit, pathSetKey(paths));
        const anchor = paths.map(literalAnchor).find(path => path !== undefined);
        if (anchor) anchors.add(anchor);
        else canFilterBase = false;
    });
    if (!readBranch) return undefined;
    // Cherry supplies candidates using whitespace-insensitive matching.
    // Prove equivalence with a verbatim patch ID and the same literal path set.
    if (branchPaths.size !== cherryCandidates.size || [...cherryCandidates].some(commit => !branchPaths.has(commit))) return false;
    const basePaths = await baseReads.candidates(readNames, baseRange, canFilterBase ? [...anchors] : [], new Set(branchPaths.values()));
    if (!basePaths) return undefined;
    if (!basePaths.size) return false;

    const patchIds = await baseReads.patchIds(readPatchIds, basePaths.keys(), [...branchPaths.keys()]);
    if (!patchIds) return undefined;
    const equivalent = new Map<string, Set<string>>();
    for (const [commit, key] of basePaths) {
        const patchId = patchIds.get(commit);
        if (!patchId) continue;
        const ids = equivalent.get(key) ?? new Set<string>();
        ids.add(patchId);
        equivalent.set(key, ids);
    }
    return [...branchPaths].every(([commit, key]) => {
        const patchId = patchIds.get(commit);
        return patchId !== undefined && equivalent.get(key)?.has(patchId) === true;
    });
}

/**
 * Detects whether a branch that failed standard ancestry checks has nonetheless
 * landed in `baseRef` via squash-merge or rebase-merge (patch-id equivalence).
 *
 * Callers must only invoke this after standard ancestry (`merge-base --is-ancestor`
 * or `for-each-ref --contains`) reports unmerged, so normally merged branches incur
 * zero extra git invocations.
 */
export async function detectPatchIdMergedInBase(input: Readonly<{
    cwd: string;
    baseRef: string;
    headRef?: string;
    /** Already read by the caller's ancestry check. */
    mergeBase?: string;
    /** Git facts already read for this exact head and base, with filenames represented as bytes. */
    branchEvidence?: Readonly<{ changedPaths: readonly string[]; hasMergeCommit: boolean }>;
    timeoutMs?: number;
    signal?: AbortSignal;
    /** Shared only by comparisons in the same repository batch. */
    baseReads?: ReturnType<typeof createPatchIdBaseReads>;
}>): Promise<PatchIdMergedDetectionResult> {
    const baseReads = input.baseReads ?? createPatchIdBaseReads();
    const headRef = input.headRef ?? 'HEAD';
    const commandOptions = {
        cwd: input.cwd,
        timeoutMs: input.timeoutMs,
        env: buildScmNonInteractiveEnv(),
        signal: input.signal,
    };
    const command = (args: string[]) => runScmCommand({ ...commandOptions, bin: 'git', args });
    const readNames = (args: string[], read: (record: string) => void) =>
        runScmCommand({ ...commandOptions, bin: 'git', args, stdoutConsumer: nulRecords(read) });

    // Run merge-base and cherry (rebase-merge / cherry-pick equivalence) in parallel.
    const [mergeBaseResult, cherryResult] = await Promise.all([
        input.mergeBase === undefined ? command(['merge-base', input.baseRef, headRef]) : null,
        command(['cherry', input.baseRef, headRef]),
    ]);
    // Git's own answer for unrelated histories, which share no commit to compare from.
    if (mergeBaseResult?.exitCode === 1 && !mergeBaseResult.timedOut && !mergeBaseResult.outputLimitExceeded) return UNMERGED;
    if (mergeBaseResult && !commandSucceeded(mergeBaseResult)) return UNMERGED_INCOMPLETE;
    const mergeBase = input.mergeBase ?? mergeBaseResult!.stdout.trim();
    if (!mergeBase) return UNMERGED_INCOMPLETE;
    // Without a complete cherry answer, only a later positive match is proof.
    let unmerged = commandSucceeded(cherryResult) ? UNMERGED : UNMERGED_INCOMPLETE;
    const branchRange = `${mergeBase}..${headRef}`;
    const baseRange = `${mergeBase}..${input.baseRef}`;
    const readPatchIds: ReadPatchIds = async commits => {
        const result = await runGitPatchId({ ...commandOptions, args: [
            'log', '--no-walk=unsorted', '--no-merges', '-p', ...PATCH_FLAGS, '--format=commit %H', '--stdin',
        ], stdin: `${commits.join('\n')}\n` });
        if (!commandSucceeded(result)) return null;
        const ids = new Map<string, string>();
        for (const line of result.stdout.split(/\r?\n/u)) {
            const id = parseSinglePatchId(line);
            const commit = line.trim().split(/\s+/u)[1];
            if (id && commit) ids.set(commit, id);
        }
        return ids;
    };

    // Rebase or cherry-pick candidates start with `- `. Cherry omits merge commits,
    // so only use these candidates for branches without merges.
    if (commandSucceeded(cherryResult)) {
        const cherryLines = cherryResult.stdout
            .split(/\r?\n/u)
            .map((line) => line.trim())
            .filter(Boolean);
        if (cherryLines.length > 0 && cherryLines.every((line) => line.startsWith('- '))) {
            let hasMergeCommit = input.branchEvidence?.hasMergeCommit;
            if (hasMergeCommit === undefined) {
                const merges = await command(['rev-list', '--merges', '--max-count=1', `${input.baseRef}..${headRef}`]);
                if (commandSucceeded(merges)) hasMergeCommit = merges.stdout.trim().length > 0;
                else unmerged = UNMERGED_INCOMPLETE;
            }
            if (hasMergeCommit === false) {
                const matches = await matchesRebasedCommits(readNames, readPatchIds, baseReads, branchRange, baseRange,
                    new Set(cherryLines.map(line => line.slice(2))));
                if (matches) return MERGED_BY_PATCH_ID;
                if (matches === undefined) unmerged = UNMERGED_INCOMPLETE;
            }
        }
    }

    // Narrow squash candidates to commits changing the same literal paths before reading patches.
    const branchFiles = new Set(input.branchEvidence?.changedPaths);
    if (!input.branchEvidence) {
        const names = await readNames(['diff', '--no-renames', '--name-only', '-z', branchRange, '--'], path => branchFiles.add(path));
        if (!commandSucceeded(names)) return UNMERGED_INCOMPLETE;
    }
    if (branchFiles.size === 0) return unmerged;

    const paths = [...branchFiles].sort();
    const anchor = paths.map(literalAnchor).find(path => path !== undefined);
    const candidates = await baseReads.candidates(readNames, baseRange, anchor ? [anchor] : [], new Set([paths.join('\0')]));
    if (!candidates) return UNMERGED_INCOMPLETE;
    if (candidates.size === 0) return unmerged;

    const [branchPatch, basePatches] = await Promise.all([
        runGitPatchId({ ...commandOptions, args: ['diff', ...PATCH_FLAGS, branchRange] }),
        baseReads.patchIds(readPatchIds, candidates.keys()),
    ]);
    if (!commandSucceeded(branchPatch) || !basePatches) return UNMERGED_INCOMPLETE;
    const branchPatchId = parseSinglePatchId(branchPatch.stdout);
    return branchPatchId && [...basePatches.values()].includes(branchPatchId)
        ? MERGED_BY_PATCH_ID : unmerged;
}
