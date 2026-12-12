import type { ScmWorktreeEnrichmentEntry } from '@happier-dev/plugin-sdk/scm';

import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { runScmCommand } from '../runtime.js';

export type PatchIdMergedDetectionResult = Readonly<{
    mergedByPatchId: boolean;
    mergeStatus: Exclude<ScmWorktreeEnrichmentEntry['mergeStatus'], 'merged_ancestry' | undefined>;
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

const inFlightBasePatchIds = new WeakMap<Map<string, Set<string>>, Map<string, Promise<Set<string> | null>>>();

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
    basePatchIdsCache?: Map<string, Set<string>>;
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

    // Run merge-base and cherry (rebase-merge / cherry-pick equivalence) in parallel.
    const [mergeBaseResult, cherryResult] = await Promise.all([
        command(['merge-base', input.baseRef, headRef]),
        command(['cherry', input.baseRef, headRef]),
    ]);
    if (!mergeBaseResult.success || mergeBaseResult.timedOut || mergeBaseResult.outputLimitExceeded) {
        return UNMERGED;
    }
    const mergeBase = mergeBaseResult.stdout.trim();
    if (!mergeBase) return UNMERGED;

    // 1. Rebase-merge / cherry-pick equivalence: every commit on headRef since
    // merge-base has an equivalent patch-id on baseRef when every line starts with `- `.
    // `git cherry` omits merge commits, so only accept this shortcut when `baseRef..headRef`
    // contains no merge commits (otherwise fall through to the full branch-diff check).
    if (cherryResult.success && !cherryResult.timedOut && !cherryResult.outputLimitExceeded) {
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

    // 2. Squash-merge equivalence: compute the branch diff patch-id and base commit
    // patch-ids in parallel, reusing `basePatchIdsCache` per (mergeBase, baseRef).
    const readBranchPatchId = async (): Promise<string | null> => {
        const branchDiff = await command([
            'diff',
            '--no-color',
            '--no-ext-diff',
            `${mergeBase}..${headRef}`,
        ]);
        if (!branchDiff.success || branchDiff.timedOut || branchDiff.outputLimitExceeded) {
            return null;
        }
        if (branchDiff.stdout.trim().length === 0) {
            return null;
        }
        const branchPatchIdResult = await command(['patch-id', '--stable'], branchDiff.stdout);
        if (!branchPatchIdResult.success || branchPatchIdResult.timedOut || branchPatchIdResult.outputLimitExceeded) {
            return null;
        }
        return parseSinglePatchId(branchPatchIdResult.stdout);
    };

    const computeBasePatchIds = async (): Promise<Set<string> | null> => {
        const baseLog = await command([
            'log',
            '--no-merges',
            '-p',
            '--no-color',
            '--no-ext-diff',
            '--format=commit %H',
            `${mergeBase}..${input.baseRef}`,
        ]);
        if (!baseLog.success || baseLog.timedOut || baseLog.outputLimitExceeded) {
            return null;
        }
        if (baseLog.stdout.trim().length === 0) {
            return new Set<string>();
        }
        const basePatchIdsResult = await command(['patch-id', '--stable'], baseLog.stdout);
        if (!basePatchIdsResult.success || basePatchIdsResult.timedOut || basePatchIdsResult.outputLimitExceeded) {
            return null;
        }
        return parsePatchIdSet(basePatchIdsResult.stdout);
    };

    const readBasePatchIds = async (): Promise<Set<string> | null> => {
        const cache = input.basePatchIdsCache;
        if (!cache) return computeBasePatchIds();
        const cacheKey = `${mergeBase}\0${input.baseRef}`;
        const cached = cache.get(cacheKey);
        if (cached) return cached;

        let pendingForCache = inFlightBasePatchIds.get(cache);
        if (!pendingForCache) {
            pendingForCache = new Map();
            inFlightBasePatchIds.set(cache, pendingForCache);
        }
        const existingPending = pendingForCache.get(cacheKey);
        if (existingPending) return existingPending;

        const promise = computeBasePatchIds().then((resolved) => {
            if (resolved) cache.set(cacheKey, resolved);
            return resolved;
        }).finally(() => {
            pendingForCache?.delete(cacheKey);
        });
        pendingForCache.set(cacheKey, promise);
        return promise;
    };

    const [branchPatchId, basePatchIds] = await Promise.all([
        readBranchPatchId(),
        readBasePatchIds(),
    ]);
    if (!branchPatchId || !basePatchIds) return UNMERGED;
    return basePatchIds.has(branchPatchId) ? MERGED_BY_PATCH_ID : UNMERGED;
}
