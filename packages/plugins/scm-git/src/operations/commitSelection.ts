import type { ScmCommitCreateRequest, ScmOperationErrorCode } from '@happier-dev/plugin-sdk/scm';
import {
    isScmPatchBoundToPath,
    SCM_COMMIT_PATCH_MAX_COUNT,
    SCM_COMMIT_PATCH_MAX_LENGTH,
    SCM_OPERATION_ERROR_CODES,
} from '@happier-dev/plugin-sdk/scm';
import { toLiteralPathspec } from '../literalPathspec.js';
import { applyPatchToIndex, createGitTemporaryIndex, runGitCommand } from './commitExecutionRuntime.js';
import { normalizePaths } from './normalizePaths.js';

type GitCommitSelection = Pick<ScmCommitCreateRequest, 'scope' | 'patches'>;
type SelectionFailure = Readonly<{ success: false; errorCode: ScmOperationErrorCode; error?: string }>;
type ValidatedSelection = Readonly<{ success: true; normalizedPatchPathSet: ReadonlySet<string> }>;

export function validateGitCommitSelection(cwd: string, request: GitCommitSelection): ValidatedSelection | SelectionFailure {
    const normalizedPatchPathSet = new Set<string>();
    if (request.patches?.length) {
        if ((request.patches?.length ?? 0) > SCM_COMMIT_PATCH_MAX_COUNT) {
            return {
                success: false,
                errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
                error: `Patch selection exceeds maximum count of ${SCM_COMMIT_PATCH_MAX_COUNT}`,
            };
        }

        for (const patch of request.patches ?? []) {
            if (patch.patch.length > SCM_COMMIT_PATCH_MAX_LENGTH) {
                return {
                    success: false,
                    errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
                    error: `Patch selection exceeds maximum size of ${SCM_COMMIT_PATCH_MAX_LENGTH} characters`,
                };
            }

            const patchText = patch.patch?.trim() ?? '';
            if (!patchText) {
                return {
                    success: false,
                    errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
                    error: 'Patch selection contains an empty patch',
                };
            }

            const normalizedPatchPath = normalizePaths([patch.path], cwd);
            if (!normalizedPatchPath.ok) {
                return {
                    success: false,
                    errorCode: SCM_OPERATION_ERROR_CODES.INVALID_PATH,
                    error: normalizedPatchPath.error,
                };
            }
            const normalizedDeclaredPath = normalizedPatchPath.normalizedPaths[0]!;
            if (!isScmPatchBoundToPath(normalizedDeclaredPath, patch.patch)) {
                return {
                    success: false,
                    errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
                    error: `Patch content is not bound to declared path: ${normalizedDeclaredPath}`,
                };
            }
            normalizedPatchPathSet.add(normalizedDeclaredPath);
        }
    }

    return { success: true, normalizedPatchPathSet };
}

export async function stageGitCommitSelection(
    cwd: string,
    request: GitCommitSelection,
    selection: ValidatedSelection,
    gitEnv: Record<string, string | undefined>,
): Promise<SelectionFailure | null> {
    if (request.scope?.kind === 'paths') {
        const normalizedInclude = normalizePaths(request.scope.include, cwd);
        if (!normalizedInclude.ok) {
            return {
                success: false,
                errorCode: SCM_OPERATION_ERROR_CODES.INVALID_PATH,
                error: normalizedInclude.error,
            };
        }

        const normalizedExclude = request.scope.exclude && request.scope.exclude.length > 0
            ? normalizePaths(request.scope.exclude, cwd)
            : { ok: true as const, normalizedPaths: [] as string[] };
        if (!normalizedExclude.ok) {
            return {
                success: false,
                errorCode: SCM_OPERATION_ERROR_CODES.INVALID_PATH,
                error: normalizedExclude.error,
            };
        }

        const excludedSet = new Set(normalizedExclude.normalizedPaths);
        const effectiveScope = new Set(normalizedInclude.normalizedPaths.filter((path) => !excludedSet.has(path)));
        for (const path of selection.normalizedPatchPathSet) effectiveScope.delete(path);
        if (effectiveScope.size === 0 && !request.patches?.length) {
            return {
                success: false,
                errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
                error: 'Commit scope excludes all included paths',
            };
        }

        if (effectiveScope.size > 0) {
            const includeResult = await runGitCommand({
                cwd,
                args: ['add', '-A', '--', ...Array.from(effectiveScope, toLiteralPathspec)],
                timeoutMs: 10_000,
                env: gitEnv,
            });
            if (!includeResult.success) {
                return {
                    success: false,
                    errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
                    error: includeResult.stderr || 'Failed to stage scoped commit paths',
                };
            }
        }
    }

    for (const patch of request.patches ?? []) {
        const patchResult = await applyPatchToIndex({
            cwd,
            patch: patch.patch,
            env: gitEnv,
        });
        if (patchResult) return patchResult;
    }
    return null;
}

/** Materialize the same selection as a commit in a temporary index, without publication. */
export async function captureGitCommitSelectionTree(input: Readonly<{
    cwd: string;
    baseTree: string;
    selection: GitCommitSelection;
    reportCleanupFailure: (message: string) => void;
}>): Promise<Readonly<{ success: true; treeOid: string }> | SelectionFailure> {
    const selection = validateGitCommitSelection(input.cwd, input.selection);
    if (!selection.success) return selection;
    const index = await createGitTemporaryIndex({ cwd: input.cwd, seed: { kind: 'tree', treeOid: input.baseTree } });
    if (!index.success) return index;
    try {
        const failure = await stageGitCommitSelection(input.cwd, input.selection, selection, index.tempIndex.env);
        if (failure) return failure;
        const result = await runGitCommand({ cwd: input.cwd, args: ['write-tree'], env: index.tempIndex.env });
        const treeOid = result.stdout.trim();
        return result.success && treeOid
            ? { success: true, treeOid }
            : { success: false, errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED, error: result.stderr };
    } finally {
        try {
            await index.tempIndex.cleanup();
        } catch (error) {
            input.reportCleanupFailure(error instanceof Error ? error.message : String(error));
        }
    }
}
