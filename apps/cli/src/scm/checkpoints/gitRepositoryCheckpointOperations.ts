import { resolveGitIndexPath } from '@happier-dev/cli-common/scm/gitTemporaryIndex';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { resolveRepositoryCheckpointAvailability } from './availability';
import { runWithScmCommandOperation } from '../commandOperation';
import type { ScmExecResult } from '../runtime';
import {
    buildRepositoryCheckpointRef,
} from './refs';
import { REPOSITORY_CHECKPOINT_RECEIPT_IDS } from './receipts';
import type {
    GitCheckpointBackendContext,
    RepositoryCheckpointAliasRequest,
    RepositoryCheckpointAliasResult,
    RepositoryCheckpointCaptureRequest,
    RepositoryCheckpointCaptureResult,
    RepositoryCheckpointRef,
} from './types';
import {
    classifyGitCheckpointCommandFailure,
    createGitCheckpointTemporaryIndex,
    GIT_CHECKPOINT_TEMPORARY_INDEX_ARGS,
    runGitCheckpointCommand,
    type GitCheckpointTemporaryIndex,
} from './gitCheckpointCommands';
import {
    hasIgnoreOrAttributeRuleChangeBetweenTrees,
    isTempIndexStatUnchanged,
    persistCheckpointIndexCacheBestEffort,
    readTempIndexStatIdentity,
    tryPublishLooseCheckpointCommitAndRef,
    tryReadLooseCheckpointRefCommitSha,
    trySeedTemporaryIndexFromCheckpointCache,
    tryWriteLooseCheckpointRef,
} from './gitCheckpointIndexCache';

export { diffGitRepositoryCheckpoints } from './gitRepositoryCheckpointDiff';

const CHECKPOINT_COMMIT_AUTHOR_ENV = {
    GIT_AUTHOR_NAME: 'Happier Checkpoint',
    GIT_AUTHOR_EMAIL: 'checkpoint@happier.dev',
    GIT_COMMITTER_NAME: 'Happier Checkpoint',
    GIT_COMMITTER_EMAIL: 'checkpoint@happier.dev',
} as const;

type CheckpointCaptureFailure = Extract<RepositoryCheckpointCaptureResult, { success: false }>;

type StagedCheckpointTree = Readonly<{
    tempIndex: GitCheckpointTemporaryIndex;
    treeSha: string;
    addStartedAtMs: number;
    cachedAnchorTreeSha: string | null;
    indexUnchangedFromCache: boolean;
}>;

function captureFailure(error: string): CheckpointCaptureFailure {
    return {
        success: false,
        kind: 'failed',
        reason: 'capture_failed',
        error,
        receipts: [],
    };
}

function validateCheckpointRef(input: RepositoryCheckpointCaptureRequest): string | null {
    try {
        const expected = buildRepositoryCheckpointRef({
            scopeId: input.checkpointRef.scopeId,
            phase: input.checkpointRef.phase,
            checkpointId: input.checkpointRef.checkpointId,
        });
        if (
            input.checkpointRef.encodedScope !== expected.encodedScope
            || input.checkpointRef.ref !== expected.ref
        ) {
            return 'Checkpoint ref is outside the Happier checkpoint namespace.';
        }
    } catch (error) {
        return error instanceof Error ? error.message : 'Checkpoint ref is invalid.';
    }
    return null;
}

function captureCommandFailure(
    result: Parameters<typeof classifyGitCheckpointCommandFailure>[0],
    fallbackError: string,
): CheckpointCaptureFailure {
    const failure = classifyGitCheckpointCommandFailure(result, fallbackError);
    return {
        success: false,
        kind: 'unavailable',
        reason: failure.reason,
        error: failure.error,
        receipts: [],
    };
}

function buildCheckpointCommitMessage(input: RepositoryCheckpointCaptureRequest): string {
    if (input.message && input.message.trim().length > 0) {
        return input.message;
    }
    return [
        `Happier repository checkpoint: ${input.checkpointRef.phase}`,
        '',
        `Scope: ${input.checkpointRef.encodedScope}`,
        `Checkpoint: ${input.checkpointRef.checkpointId}`,
    ].join('\n');
}

export async function captureGitRepositoryCheckpoint(
    input: RepositoryCheckpointCaptureRequest,
): Promise<RepositoryCheckpointCaptureResult> {
    return runWithScmCommandOperation(input.context.signal, () => captureCheckpoint(input));
}

async function captureCheckpoint(input: RepositoryCheckpointCaptureRequest): Promise<RepositoryCheckpointCaptureResult> {
    const checkpointRefError = validateCheckpointRef(input);
    if (checkpointRefError) return captureFailure(checkpointRefError);

    return withStagedCheckpointTree<RepositoryCheckpointCaptureResult>(input.context, async (staged, { repoRoot, sourceIndexPath }) => {
        const { treeSha, addStartedAtMs } = staged;
        const commitMessage = buildCheckpointCommitMessage(input);
        let commitSha = await tryPublishLooseCheckpointCommitAndRef({
            sourceIndexPath,
            treeSha,
            message: commitMessage,
            ref: input.checkpointRef.ref,
            authorName: CHECKPOINT_COMMIT_AUTHOR_ENV.GIT_AUTHOR_NAME,
            authorEmail: CHECKPOINT_COMMIT_AUTHOR_ENV.GIT_AUTHOR_EMAIL,
            committerName: CHECKPOINT_COMMIT_AUTHOR_ENV.GIT_COMMITTER_NAME,
            committerEmail: CHECKPOINT_COMMIT_AUTHOR_ENV.GIT_COMMITTER_EMAIL,
        });
        if (!commitSha) {
            const commitTree = await runGitCheckpointCommand({
                cwd: repoRoot,
                args: ['commit-tree', treeSha],
                stdin: commitMessage,
                env: {
                    ...staged.tempIndex.env,
                    ...CHECKPOINT_COMMIT_AUTHOR_ENV,
                },
            });
            if (!commitTree.success) return captureCommandFailure(commitTree, 'Failed to create checkpoint commit');
            commitSha = commitTree.stdout.trim();
            if (!commitSha) return captureFailure('Failed to create checkpoint commit');

            const updateRef = await runGitCheckpointCommand({
                cwd: repoRoot,
                args: ['update-ref', input.checkpointRef.ref, commitSha],
            });
            if (!updateRef.success) return captureCommandFailure(updateRef, 'Failed to update checkpoint ref');
        }

        await persistCheckpointIndexCacheBestEffort({
            repoRoot,
            sourceIndexPath,
            tempIndexPath: staged.tempIndex.indexPath,
            addStartedAtMs,
            anchorRef: input.checkpointRef.ref,
            anchorCommitSha: commitSha,
            anchorTreeSha: treeSha,
            reuseUnchangedCacheIndex: staged.indexUnchangedFromCache,
        });

        return {
            success: true,
            checkpointRef: input.checkpointRef,
            commitSha,
            treeSha,
            receipts: [
                {
                    id: REPOSITORY_CHECKPOINT_RECEIPT_IDS.captured,
                    ref: input.checkpointRef.ref,
                    commitSha,
                    treeSha,
                    phase: input.checkpointRef.phase,
                },
                ...(input.checkpointRef.phase === 'turn-final'
                    ? [{
                        id: REPOSITORY_CHECKPOINT_RECEIPT_IDS.finalized,
                        ref: input.checkpointRef.ref,
                        commitSha,
                        treeSha,
                        phase: input.checkpointRef.phase,
                    } as const]
                    : []),
            ],
        };
    });
}

/** Read the same Git tree as a capture without publishing a checkpoint commit or ref. */
export async function readGitRepositoryCheckpointTree(context: GitCheckpointBackendContext) {
    return runWithScmCommandOperation(context.signal, () => withStagedCheckpointTree(context, ({ treeSha }) => ({
        success: true as const,
        treeSha,
    })));
}

async function withStagedCheckpointTree<TResult>(
    context: GitCheckpointBackendContext,
    consume: (staged: StagedCheckpointTree, repository: Readonly<{ repoRoot: string; sourceIndexPath: string }>) => TResult | Promise<TResult>,
): Promise<TResult | CheckpointCaptureFailure> {
    const availability = resolveRepositoryCheckpointAvailability({ context });
    if (!availability.available) {
        return {
            success: false,
            kind: 'unavailable',
            reason: availability.reason,
            error: availability.message,
            receipts: [],
        };
    }

    let sourceIndexPath = context.checkpointGitPaths?.index;
    if (!sourceIndexPath) {
        const resolved = await resolveGitIndexPath({
            cwd: availability.repoRoot,
            runGit: runGitCheckpointCommand,
            fromCommandPath: currentWorkspaceSource().commandPaths?.fromCommandPath,
        });
        if (!resolved.success) {
            const failure = resolved.commandResult
                ? classifyGitCheckpointCommandFailure(resolved.commandResult, resolved.error)
                : { reason: 'command_failed' as const, error: resolved.error };
            return {
                success: false,
                kind: 'unavailable',
                reason: failure.reason,
                error: failure.error,
                receipts: [],
            };
        }
        sourceIndexPath = resolved.indexPath;
    }

    const stageAndWriteTree = async (allowCachedIndex: boolean): Promise<
        | Readonly<{ success: true; staged: StagedCheckpointTree }>
        | Readonly<{ success: false; result: CheckpointCaptureFailure }>
    > => {
        const cachedSeed = allowCachedIndex
            ? await trySeedTemporaryIndexFromCheckpointCache({
                repoRoot: availability.repoRoot,
                sourceIndexPath,
            })
            : null;
        let tempIndex: GitCheckpointTemporaryIndex;
        if (cachedSeed) {
            tempIndex = cachedSeed.tempIndex;
        } else {
            const temporaryIndex = await createGitCheckpointTemporaryIndex({
                cwd: availability.repoRoot,
                indexPath: sourceIndexPath,
            });
            if (!temporaryIndex.success) {
                return {
                    success: false,
                    result: {
                        success: false,
                        kind: 'unavailable',
                        reason: temporaryIndex.reason,
                        error: temporaryIndex.error,
                        receipts: [],
                    },
                };
            }
            tempIndex = temporaryIndex.tempIndex;
        }

        let retained = false;
        try {
            const preAddStat = cachedSeed
                ? await readTempIndexStatIdentity(tempIndex.indexPath)
                : null;
            const addStartedAtMs = Date.now();
            const stageAll = await runGitCheckpointCommand({
                cwd: availability.repoRoot,
                args: [...GIT_CHECKPOINT_TEMPORARY_INDEX_ARGS, '-c', 'core.looseCompression=1', 'add', '-A', '--', '.'],
                env: tempIndex.env,
            });
            if (!stageAll.success) {
                return { success: false, result: captureCommandFailure(stageAll, 'Failed to stage checkpoint contents') };
            }

            // If `git add` left the cache-seeded temporary index untouched (same inode,
            // size, mtime, ctime), its tree OID is provably the verified `anchorTreeSha`.
            let treeSha: string;
            let indexUnchangedFromCache = false;
            if (cachedSeed && preAddStat) {
                const postAddStat = await readTempIndexStatIdentity(tempIndex.indexPath);
                if (isTempIndexStatUnchanged(preAddStat, postAddStat)) {
                    treeSha = cachedSeed.anchorTreeSha;
                    indexUnchangedFromCache = true;
                } else {
                    const writeTree = await runGitCheckpointCommand({
                        cwd: availability.repoRoot,
                        args: [...GIT_CHECKPOINT_TEMPORARY_INDEX_ARGS, 'write-tree'],
                        env: tempIndex.env,
                    });
                    if (!writeTree.success) {
                        return { success: false, result: captureCommandFailure(writeTree, 'Failed to write checkpoint tree') };
                    }
                    treeSha = writeTree.stdout.trim();
                }
            } else {
                const writeTree = await runGitCheckpointCommand({
                    cwd: availability.repoRoot,
                    args: [...GIT_CHECKPOINT_TEMPORARY_INDEX_ARGS, 'write-tree'],
                    env: tempIndex.env,
                });
                if (!writeTree.success) {
                    return { success: false, result: captureCommandFailure(writeTree, 'Failed to write checkpoint tree') };
                }
                treeSha = writeTree.stdout.trim();
            }
            if (!treeSha) return { success: false, result: captureFailure('Failed to write checkpoint tree') };

            retained = true;
            return {
                success: true,
                staged: {
                    tempIndex,
                    treeSha,
                    addStartedAtMs,
                    cachedAnchorTreeSha: cachedSeed?.anchorTreeSha ?? null,
                    indexUnchangedFromCache,
                },
            };
        } finally {
            if (!retained) await tempIndex.cleanup();
        }
    };

    let stagedAttempt = await stageAndWriteTree(true);
    if (!stagedAttempt.success) return stagedAttempt.result;

    let staged = stagedAttempt.staged;
    try {
        if (
            staged.cachedAnchorTreeSha !== null
            && await hasIgnoreOrAttributeRuleChangeBetweenTrees({
                repoRoot: availability.repoRoot,
                previousTreeSha: staged.cachedAnchorTreeSha,
                nextTreeSha: staged.treeSha,
            })
        ) {
            await staged.tempIndex.cleanup();
            stagedAttempt = await stageAndWriteTree(false);
            if (!stagedAttempt.success) return stagedAttempt.result;
            staged = stagedAttempt.staged;
        }

        return await consume(staged, { repoRoot: availability.repoRoot, sourceIndexPath });
    } finally {
        await staged.tempIndex.cleanup();
    }
}

function validateAliasRefs(sourceRef: RepositoryCheckpointRef, targetRef: RepositoryCheckpointRef): string | null {
    if (sourceRef.scopeId !== targetRef.scopeId) return 'Checkpoint alias refs must share the same scope.';
    if (sourceRef.phase !== 'message-start') return 'Checkpoint alias source must be a message-start ref.';
    if (targetRef.phase !== 'turn-start') return 'Checkpoint alias target must be a turn-start ref.';
    for (const checkpointRef of [sourceRef, targetRef]) {
        const expected = buildRepositoryCheckpointRef({
            scopeId: checkpointRef.scopeId,
            phase: checkpointRef.phase,
            checkpointId: checkpointRef.checkpointId,
        });
        if (checkpointRef.encodedScope !== expected.encodedScope || checkpointRef.ref !== expected.ref) {
            return 'Checkpoint alias ref is outside the Happier checkpoint namespace.';
        }
    }
    return null;
}

export async function aliasGitRepositoryCheckpoint(
    input: RepositoryCheckpointAliasRequest,
): Promise<RepositoryCheckpointAliasResult> {
    const refError = validateAliasRefs(input.sourceRef, input.targetRef);
    if (refError) {
        return {
            success: false,
            kind: 'failed',
            reason: 'invalid_ref',
            error: refError,
            receipts: [],
        };
    }

    const availability = resolveRepositoryCheckpointAvailability({ context: input.context });
    if (!availability.available) {
        return {
            success: false,
            kind: 'unavailable',
            reason: availability.reason,
            error: availability.message,
            receipts: [],
        };
    }

    const allowDirectLocalRefAccess = !input.context.scmCommandRunner;
    const sourceIndexPath = allowDirectLocalRefAccess ? input.context.checkpointGitPaths?.index : undefined;
    const directSourceCommitSha = !input.sourceCommitSha && sourceIndexPath
        ? await tryReadLooseCheckpointRefCommitSha({ sourceIndexPath, ref: input.sourceRef.ref })
        : null;
    const resolvedSourceCommitSha = input.sourceCommitSha ?? directSourceCommitSha ?? undefined;

    const source: ScmExecResult = resolvedSourceCommitSha
        ? { success: true, stdout: resolvedSourceCommitSha, stderr: '', exitCode: 0 }
        : await runGitCheckpointCommand({
            cwd: availability.repoRoot,
            args: ['rev-parse', '--verify', `${input.sourceRef.ref}^{commit}`],
        });
    if (!source.success) {
        const stderr = source.stderr.trim();
        if (/\b(needed a single revision|unknown revision|not a valid object name|bad revision)\b/i.test(stderr)) {
            return {
                success: false,
                kind: 'unavailable',
                reason: 'missing_source',
                error: 'Checkpoint alias source ref is unavailable.',
                receipts: [],
            };
        }
        const failure = classifyGitCheckpointCommandFailure(source, 'Failed to read checkpoint alias source ref');
        return {
            success: false,
            kind: 'unavailable',
            reason: failure.reason,
            error: failure.error,
            receipts: [],
        };
    }

    const commitSha = source.stdout.trim();
    if (!commitSha) {
        return {
            success: false,
            kind: 'unavailable',
            reason: 'missing_source',
            error: 'Checkpoint alias source ref is unavailable.',
            receipts: [],
        };
    }

    const wroteDirectRef = sourceIndexPath
        ? await tryWriteLooseCheckpointRef({ sourceIndexPath, ref: input.targetRef.ref, commitSha })
        : false;
    if (!wroteDirectRef) {
        const update = await runGitCheckpointCommand({
            cwd: availability.repoRoot,
            args: ['update-ref', input.targetRef.ref, commitSha],
        });
        if (!update.success) {
            const failure = classifyGitCheckpointCommandFailure(update, 'Failed to update checkpoint alias target ref');
            return {
                success: false,
                kind: 'unavailable',
                reason: failure.reason,
                error: failure.error,
                receipts: [],
            };
        }
    }

    return {
        success: true,
        sourceRef: input.sourceRef,
        targetRef: input.targetRef,
        commitSha,
        receipts: [{
            id: REPOSITORY_CHECKPOINT_RECEIPT_IDS.aliased,
            ref: input.targetRef.ref,
            commitSha,
            phase: input.targetRef.phase,
        }],
    };
}
