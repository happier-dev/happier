import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { runScmCommand } from '../runtime.js';

export type GitWorktreeMergeStatus = 'merged_ancestry' | 'merged_patch_id' | 'unmerged';

export type PatchIdMergedDetectionResult = Readonly<{
    mergedByPatchId: boolean;
    mergeStatus: 'merged_patch_id' | 'unmerged';
}>;

const UNMERGED: PatchIdMergedDetectionResult = Object.freeze({
    mergedByPatchId: false,
    mergeStatus: 'unmerged',
});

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

function parsePatchIdSet(stdout: string): Set<string> {
    const patchIds = new Set<string>();
    for (const rawLine of stdout.split(/\r?\n/u)) {
        const line = rawLine.trim();
        if (!line) continue;
        const token = line.split(/\s+/u)[0] ?? '';
        if (VALID_PATCH_ID_RE.test(token) && !ZERO_PATCH_ID_RE.test(token)) {
            patchIds.add(token.toLowerCase());
        }
    }
    return patchIds;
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
    timeoutMs?: number;
    signal?: AbortSignal;
}>): Promise<PatchIdMergedDetectionResult> {
    const headRef = input.headRef ?? 'HEAD';
    const command = (args: string[], stdin?: string) => runScmCommand({
        bin: 'git',
        cwd: input.cwd,
        args,
        stdin,
        timeoutMs: input.timeoutMs,
        env: buildScmNonInteractiveEnv(),
        signal: input.signal,
    });

    const mergeBaseResult = await command(['merge-base', input.baseRef, headRef]);
    if (!mergeBaseResult.success || mergeBaseResult.timedOut || mergeBaseResult.outputLimitExceeded) {
        return UNMERGED;
    }
    const mergeBase = mergeBaseResult.stdout.trim();
    if (!mergeBase) return UNMERGED;

    // 1. Rebase-merge / cherry-pick equivalence: every commit on headRef since
    // merge-base has an equivalent patch-id on baseRef when every line starts with `- `.
    const cherryResult = await command(['cherry', input.baseRef, headRef]);
    if (cherryResult.success && !cherryResult.timedOut && !cherryResult.outputLimitExceeded) {
        const cherryLines = cherryResult.stdout
            .split(/\r?\n/u)
            .map((line) => line.trim())
            .filter(Boolean);
        if (cherryLines.length > 0 && cherryLines.every((line) => line.startsWith('- '))) {
            return MERGED_BY_PATCH_ID;
        }
    }

    // 2. Squash-merge equivalence: compare the combined branch diff patch-id
    // against non-merge commits landed on baseRef since the merge-base.
    const branchDiff = await command([
        'diff',
        '--no-color',
        '--no-ext-diff',
        `${mergeBase}..${headRef}`,
    ]);
    if (!branchDiff.success || branchDiff.timedOut || branchDiff.outputLimitExceeded) {
        return UNMERGED;
    }
    if (branchDiff.stdout.trim().length === 0) {
        return UNMERGED;
    }

    const branchPatchIdResult = await command(['patch-id', '--stable'], branchDiff.stdout);
    if (!branchPatchIdResult.success || branchPatchIdResult.timedOut || branchPatchIdResult.outputLimitExceeded) {
        return UNMERGED;
    }
    const branchPatchId = parseSinglePatchId(branchPatchIdResult.stdout);
    if (!branchPatchId) return UNMERGED;

    const baseLog = await command([
        'log',
        '--no-merges',
        '--max-count=500',
        '-p',
        '--no-color',
        '--no-ext-diff',
        '--format=commit %H',
        `${mergeBase}..${input.baseRef}`,
    ]);
    if (!baseLog.success || baseLog.timedOut || baseLog.outputLimitExceeded) {
        return UNMERGED;
    }
    if (baseLog.stdout.trim().length === 0) {
        return UNMERGED;
    }

    const basePatchIdsResult = await command(['patch-id', '--stable'], baseLog.stdout);
    if (!basePatchIdsResult.success || basePatchIdsResult.timedOut || basePatchIdsResult.outputLimitExceeded) {
        return UNMERGED;
    }

    const basePatchIds = parsePatchIdSet(basePatchIdsResult.stdout);
    return basePatchIds.has(branchPatchId) ? MERGED_BY_PATCH_ID : UNMERGED;
}
