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
    timeoutMs?: number;
    signal?: AbortSignal;
}>): Promise<PatchIdMergedDetectionResult> {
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
    if (mergeBaseResult && !commandSucceeded(mergeBaseResult)) return UNMERGED_INCOMPLETE;
    const mergeBase = input.mergeBase ?? mergeBaseResult!.stdout.trim();
    if (!mergeBase) return UNMERGED_INCOMPLETE;
    // Without a complete cherry answer, only a later positive match is proof.
    const unmerged = commandSucceeded(cherryResult) ? UNMERGED : UNMERGED_INCOMPLETE;

    // 1. Rebase-merge / cherry-pick equivalence: every commit on headRef since
    // merge-base has an equivalent patch-id on baseRef when every line starts with `- `.
    // `git cherry` omits merge commits, so only accept this shortcut when `baseRef..headRef`
    // contains no merge commits (otherwise fall through to the full branch-diff check).
    if (commandSucceeded(cherryResult)) {
        const cherryLines = cherryResult.stdout
            .split(/\r?\n/u)
            .map((line) => line.trim())
            .filter(Boolean);
        if (cherryLines.length > 0 && cherryLines.every((line) => line.startsWith('- '))) {
            const mergesResult = await command(['rev-list', '--merges', '--max-count=1', `${input.baseRef}..${headRef}`]);
            if (
                mergesResult.success
                && !mergesResult.timedOut
                && !mergesResult.outputLimitExceeded
                && mergesResult.stdout.trim().length === 0
            ) {
                return MERGED_BY_PATCH_ID;
            }
        }
    }

    // Squashes must change the same literal paths, even when patch-id would
    // ignore whitespace in their names. Read patch text only after that check.
    const branchRange = `${mergeBase}..${headRef}`;
    const branchFiles = new Set<string>();
    const names = await readNames(['diff', '--no-renames', '--name-only', '-z', branchRange, '--'], path => branchFiles.add(path));
    if (!commandSucceeded(names)) return UNMERGED_INCOMPLETE;
    if (branchFiles.size === 0) return unmerged;

    let anchor: string | undefined;
    for (const path of branchFiles) {
        const decoded = Buffer.from(path, 'latin1').toString('utf8');
        if (Buffer.from(decoded, 'utf8').toString('latin1') === path) {
            anchor = toRepoRootLiteralPathspec(decoded);
            break;
        }
    }
    // Node's argv cannot express invalid UTF-8. In that case keep the filename
    // comparison byte-exact and walk only metadata without a pathspec.
    const candidates: string[] = [];
    let commit: string | undefined;
    let count = 0;
    let matches = true;
    const keepCandidate = () => {
        if (commit && matches && count === branchFiles.size) candidates.push(commit);
    };
    const metadata = await readNames([
        'log', '--no-follow', '--no-show-signature',
        '--full-history', '--no-merges', '--no-renames', '--full-diff', '--name-only', '-z',
        '--format=%x00%H', `${mergeBase}..${input.baseRef}`, '--', ...(anchor ? [anchor] : []),
    ], record => {
        if (record === '') {
            keepCandidate();
            commit = undefined;
            count = 0;
            matches = true;
        } else if (commit === undefined) {
            commit = record;
        } else {
            // Git adds one newline before the first filename of each commit.
            const path = count === 0 ? record.slice(1) : record;
            count += 1;
            matches = matches && branchFiles.has(path);
        }
    });
    if (!commandSucceeded(metadata)) return UNMERGED_INCOMPLETE;
    keepCandidate();
    if (candidates.length === 0) return unmerged;

    const patchFlags = ['--no-color', '--no-ext-diff'];
    const [branchPatch, basePatches] = await Promise.all([
        runGitPatchId({ ...commandOptions, args: ['diff', ...patchFlags, branchRange] }),
        runGitPatchId({ ...commandOptions, args: [
            'log', '--no-walk=unsorted', '--no-merges', '-p', ...patchFlags, '--format=commit %H', '--stdin',
        ], stdin: `${candidates.join('\n')}\n` }),
    ]);
    if (!commandSucceeded(branchPatch) || !commandSucceeded(basePatches)) return UNMERGED_INCOMPLETE;
    const branchPatchId = parseSinglePatchId(branchPatch.stdout);
    return branchPatchId && basePatches.stdout.split(/\r?\n/u).some(line => parseSinglePatchId(line) === branchPatchId)
        ? MERGED_BY_PATCH_ID : unmerged;
}
