import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { executeCheckpointCodeRollback } from './execute';
import {
    applyGitCheckpointReversePatch,
    createGitRollbackBackup,
    createGitRollbackStash,
} from './gitCheckpointRollbackOperations';
import { buildGitCheckpointRollbackScopeId } from './gitCheckpointRollbackScope';
import type { CheckpointRollbackOrchestrationDependencies } from './types';
import { captureGitRepositoryCheckpoint } from '../gitRepositoryCheckpointOperations';
import { buildRepositoryCheckpointRefs } from '../refs';
import { retainRepositoryCheckpointTurnEvidence } from '../sessionEvidence';
import type { ScmBackendContext } from '../../types';

const baseRequest = {
    v: 1,
    sessionId: 'session-1',
    turnId: 'turn-1',
    cwd: '/repo',
    expectedStartRef: 'refs/happier/checkpoints/c2Vzc2lvbi0x/turn-start/turn-1',
    expectedFinalRef: 'refs/happier/checkpoints/c2Vzc2lvbi0x/turn-final/turn-1',
} as const;

describe('executeCheckpointCodeRollback', () => {
    it('rejects conversation-composition modes before code rollback mutation dependencies run', async () => {
        const captureBackup: CheckpointRollbackOrchestrationDependencies['captureBackup'] = vi.fn(async () => ({
            success: true as const,
            backupCheckpointRef: 'refs/happier/checkpoints/c2Vzc2lvbi0x/rollback-backup/rollback-1',
            receipts: ['checkpoint.rollback_backup_captured' as const],
        }));
        const createStash: NonNullable<CheckpointRollbackOrchestrationDependencies['createStash']> = vi.fn(async () => ({
            success: true as const,
            gitStashRef: 'stash@{0}',
        }));
        const applyReversePatch: CheckpointRollbackOrchestrationDependencies['applyReversePatch'] = vi.fn(async () => ({
            status: 'applied' as const,
            changedPaths: [],
            skippedPaths: [],
            receipts: ['checkpoint.rollback_applied' as const],
            diagnostics: [],
        }));

        const result = await executeCheckpointCodeRollback({
            request: {
                ...baseRequest,
                codeMode: 'conversation_and_code_with_stash',
                backupMode: 'happier_checkpoint_and_git_stash',
            },
            conversationRollbackSupported: true,
            deps: {
                captureBackup,
                createStash,
                applyReversePatch,
            },
        });

        expect(result.status).toBe('unavailable');
        expect(result.diagnostics).toContain('checkpoint_code_rollback_requires_code_only_mode');
        expect(captureBackup).not.toHaveBeenCalled();
        expect(createStash).not.toHaveBeenCalled();
        expect(applyReversePatch).not.toHaveBeenCalled();
    });

    it('stops before stash and reverse patch when backup capture fails', async () => {
        const createStash = vi.fn();
        const applyReversePatch = vi.fn();

        const result = await executeCheckpointCodeRollback({
            request: {
                ...baseRequest,
                codeMode: 'code_only_with_stash',
                backupMode: 'happier_checkpoint_and_git_stash',
                codeOnlyTranscriptDivergenceConfirmed: true,
            },
            conversationRollbackSupported: true,
            deps: {
                captureBackup: async () => ({ success: false, diagnostics: ['capture_failed'] }),
                createStash,
                applyReversePatch: ({ withBackup }) => withBackup(applyReversePatch),
            },
        });

        expect(result.status).toBe('unavailable');
        expect(result.receipts).toEqual(['checkpoint.rollback_aborted']);
        expect(createStash).not.toHaveBeenCalled();
        expect(applyReversePatch).not.toHaveBeenCalled();
    });

    it('stops before reverse patch when optional stash fails', async () => {
        const applyReversePatch = vi.fn();

        const result = await executeCheckpointCodeRollback({
            request: {
                ...baseRequest,
                codeMode: 'code_only_with_stash',
                backupMode: 'happier_checkpoint_and_git_stash',
                codeOnlyTranscriptDivergenceConfirmed: true,
            },
            conversationRollbackSupported: false,
            deps: {
                captureBackup: async () => ({
                    success: true,
                    backupCheckpointRef: 'refs/happier/checkpoints/c2Vzc2lvbi0x/rollback-backup/rollback-1',
                    receipts: ['checkpoint.rollback_backup_captured'],
                }),
                createStash: async () => ({ success: false, diagnostics: ['stash_failed'] }),
                applyReversePatch: ({ withBackup }) => withBackup(applyReversePatch),
            },
        });

        expect(result.status).toBe('aborted');
        expect(result.backupCheckpointRef).toContain('/rollback-backup/');
        expect(result.receipts).toEqual(['checkpoint.rollback_backup_captured', 'checkpoint.rollback_aborted']);
        expect(applyReversePatch).not.toHaveBeenCalled();
    });

    it('returns applied result with backup receipt before applied receipt', async () => {
        const result = await executeCheckpointCodeRollback({
            request: {
                ...baseRequest,
                codeMode: 'code_only_without_stash',
                backupMode: 'happier_checkpoint_only',
                codeOnlyTranscriptDivergenceConfirmed: true,
            },
            conversationRollbackSupported: true,
            deps: {
                captureBackup: async () => ({
                    success: true,
                    backupCheckpointRef: 'refs/happier/checkpoints/c2Vzc2lvbi0x/rollback-backup/rollback-1',
                    receipts: ['checkpoint.rollback_backup_captured'],
                }),
                applyReversePatch: ({ withBackup }) => withBackup(async () => ({
                    status: 'applied',
                    changedPaths: ['tracked.txt'],
                    skippedPaths: [],
                    receipts: ['checkpoint.rollback_applied'],
                    diagnostics: [],
                })),
            },
        });

        expect(result).toMatchObject({
            status: 'applied',
            changedPaths: ['tracked.txt'],
            receipts: ['checkpoint.rollback_backup_captured', 'checkpoint.rollback_applied'],
        });
    });

    it.each([
        { scenario: 'proven Agent edit', skipped: [] },
        { scenario: 'Agent shell command', skipped: ['shell.txt'] },
        { scenario: 'new file from someone else', skipped: ['foreign.txt'] },
        { scenario: 'mixed edit', skipped: ['tracked.txt'] },
        { scenario: 'edit after the turn', skipped: ['foreign.txt'] },
    ])('backs up and rewinds real Git for $scenario at the right boundary', async ({ scenario, skipped }) => {
        // Git is the only process boundary; planning, orchestration and the rollback operations are real.
        const repoRoot = mkdtempSync(join(tmpdir(), 'happier-checkpoint-rollback-applied-'));
        try {
            execFileSync('git', ['init'], { cwd: repoRoot, stdio: 'ignore' });
            execFileSync('git', ['config', 'user.email', 'checkpoint@happier.dev'], { cwd: repoRoot });
            execFileSync('git', ['config', 'user.name', 'Happier Checkpoint Test'], { cwd: repoRoot });
            writeFileSync(join(repoRoot, 'tracked.txt'), 'base\n', 'utf8');
            execFileSync('git', ['add', 'tracked.txt'], { cwd: repoRoot });
            execFileSync('git', ['commit', '-m', 'initial'], { cwd: repoRoot, stdio: 'ignore' });
            const context: ScmBackendContext = {
                cwd: repoRoot,
                projectKey: `test:${repoRoot}`,
                detection: { isRepo: true, rootPath: repoRoot, mode: '.git' },
            };
            const scopeId = buildGitCheckpointRollbackScopeId({ repoRoot, sessionId: 'session-1' });
            const refs = buildRepositoryCheckpointRefs({ scopeId, turnId: 'turn-1' });
            if (!refs.turnStart || !refs.turnFinal) throw new Error('Missing turn checkpoint refs');
            const turnStartRef = refs.turnStart;
            const turnFinalRef = refs.turnFinal;
            expect((await captureGitRepositoryCheckpoint({ context, checkpointRef: turnStartRef })).success).toBe(true);
            const trackedPath = join(repoRoot, 'tracked.txt');
            const finalText = scenario === 'mixed edit' ? 'changed by turn\nalso changed locally\n' : 'changed by turn\n';
            writeFileSync(trackedPath, finalText, 'utf8');
            if (scenario === 'Agent shell command') {
                execFileSync(process.execPath, ['-e', "require('node:fs').writeFileSync('shell.txt', 'made by a shell command')"],
                    { cwd: repoRoot });
            } else if (skipped.includes('foreign.txt')) {
                writeFileSync(join(repoRoot, 'foreign.txt'), 'new local work', 'utf8');
            }
            expect((await captureGitRepositoryCheckpoint({ context, checkpointRef: turnFinalRef })).success).toBe(true);
            await retainRepositoryCheckpointTurnEvidence({ cwd: repoRoot, scopeId, turnChangeSet: {
                sessionId: 'session-1', turnId: 'turn-1', seqRange: { startSeqInclusive: 1, endSeqInclusive: 2 },
                provider: 'claude', status: 'completed', derivedAt: 1,
                files: [{ filePath: 'tracked.txt', changeKind: 'modified', source: 'provider_tool',
                    provider: 'claude', confidence: 'exact', oldText: 'base\n', newText: 'changed by turn\n' }],
                repositoryCheckpoint: {
                    version: 1, scopeId, startRef: turnStartRef.ref, finalRef: turnFinalRef.ref,
                    contentConfidence: 'exact', baseRefSource: 'turn_start',
                    attributionScope: 'no_happier_checkpoint_overlap_observed', receipts: [],
                },
            } });

            const rollbackId = 'rollback-1';
            const rollback = (includeUnattributedChanges?: boolean) => executeCheckpointCodeRollback({
                request: {
                    ...(includeUnattributedChanges === undefined ? {} : { includeUnattributedChanges }),
                    v: 1,
                    sessionId: 'session-1',
                    turnId: 'turn-1',
                    cwd: repoRoot,
                    codeMode: 'code_only_with_stash',
                    backupMode: 'happier_checkpoint_and_git_stash',
                    expectedStartRef: turnStartRef.ref,
                    expectedFinalRef: turnFinalRef.ref,
                    codeOnlyTranscriptDivergenceConfirmed: true,
                },
                conversationRollbackSupported: true,
                deps: {
                    captureBackup: async ({ request }) => await createGitRollbackBackup({ context, request, rollbackId }),
                    createStash: async ({ request }) => await createGitRollbackStash({ context, request, rollbackId }),
                    applyReversePatch: async ({ request, withBackup }) =>
                        await applyGitCheckpointReversePatch({ context, request, withBackup }),
                },
            });

            const first = await rollback(scenario === 'new file from someone else' ? false : undefined);
            if (skipped.length > 0) {
                expect(first).toMatchObject({
                    status: 'conflict',
                    changedPaths: [],
                    skippedPaths: skipped,
                    diagnostics: ['checkpoint_rollback_unattributed_changes'],
                    receipts: ['checkpoint.rollback_conflict'],
                });
                expect(readFileSync(trackedPath, 'utf8')).toBe(finalText);
                const extraPath = skipped.find(path => path !== 'tracked.txt');
                if (extraPath) expect(existsSync(join(repoRoot, extraPath))).toBe(true);
                expect(execFileSync('git', ['stash', 'list'], { cwd: repoRoot, encoding: 'utf8' })).toBe('');
                expect(execFileSync('git', ['for-each-ref', '--format=%(refname)'], { cwd: repoRoot, encoding: 'utf8' }))
                    .not.toContain('/rollback-backup/');
            }
            if (scenario === 'edit after the turn') {
                writeFileSync(trackedPath, 'after the turn\n', 'utf8');
                for (const include of [undefined, true]) {
                    expect(await rollback(include)).toMatchObject({
                        status: 'conflict',
                        changedPaths: [],
                        diagnostics: ['checkpoint_rollback_worktree_diverged'],
                    });
                }
                expect(readFileSync(trackedPath, 'utf8')).toBe('after the turn\n');
                expect(readFileSync(join(repoRoot, 'foreign.txt'), 'utf8')).toBe('new local work');
                return;
            }

            const result = skipped.length > 0 ? await rollback(true) : first;
            expect(result).toMatchObject({
                status: 'applied',
                changedPaths: [...new Set([...skipped, 'tracked.txt'])].sort(),
                receipts: ['checkpoint.rollback_backup_captured', 'checkpoint.rollback_applied'],
                diagnostics: [],
            });
            expect(readFileSync(trackedPath, 'utf8')).toBe('base\n');
            const extraPath = skipped.find(path => path !== 'tracked.txt');
            if (extraPath) expect(existsSync(join(repoRoot, extraPath))).toBe(false);
            expect(result.backupCheckpointRef).toContain('/rollback-backup/');
            const backupTree = execFileSync('git', ['rev-parse', `${result.backupCheckpointRef}^{tree}`], { cwd: repoRoot, encoding: 'utf8' }).trim();
            expect(backupTree).toBe(execFileSync('git', ['rev-parse', `${refs.turnFinal.ref}^{tree}`], { cwd: repoRoot, encoding: 'utf8' }).trim());
            expect(result.gitStashRef).toBe('stash@{0}');
            expect(execFileSync('git', ['show', `${result.gitStashRef}:tracked.txt`], { cwd: repoRoot, encoding: 'utf8' })).toBe(finalText);
        } finally {
            rmSync(repoRoot, { recursive: true, force: true });
        }
    });
});
