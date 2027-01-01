import {
    CHECKPOINT_ROLLBACK_UNATTRIBUTED_CHANGES,
    type CheckpointCodeRollbackResult,
} from '@happier-dev/protocol/sessions/control/rollback/checkpointCodeRollback';
import type { TurnChangeSet } from '@happier-dev/protocol/sessions/changes/types';
import { compareTurnChangeSetChronology, projectChangedFilesAttribution } from '@happier-dev/protocol/sessions/changes/mergeTurnChangeSets';

import { readCheckpointTextBlob, replayCheckpointFileEdits } from '../replayCheckpointFileEdits';
import { buildRepositoryCheckpointScopePrefix, createRepositoryCheckpointScopeMatcher } from '../refs';
import { iterateRepositoryCheckpointTurnEvidence, readRepositoryCheckpointTurnEvidence } from '../sessionEvidence';
import { CHECKPOINT_ROLLBACK_RECEIPT_IDS } from './receipts';
import type { CheckpointCodeRollbackRequest, CheckpointRollbackApplyContext } from './types';
import {
    buildGitCheckpointRollbackScopeId,
    buildGitRollbackBackupRef,
    validateGitCheckpointRollbackRequestScope,
} from './gitCheckpointRollbackScope';
import { resolveRepositoryCheckpointAvailability } from '../availability';
import type { ScmBackendContext } from '../../types';
import { hasGitBinaryPatchMarker } from '../../hasGitBinaryPatchMarker';
import {
    classifyGitCheckpointCommandFailure,
    createGitCheckpointTemporaryIndex,
    runGitCheckpointCommand,
} from '../gitCheckpointCommands';

const CHECKPOINT_COMMIT_AUTHOR_ENV = {
    GIT_AUTHOR_NAME: 'Happier Checkpoint',
    GIT_AUTHOR_EMAIL: 'checkpoint@happier.dev',
    GIT_COMMITTER_NAME: 'Happier Checkpoint',
    GIT_COMMITTER_EMAIL: 'checkpoint@happier.dev',
} as const;

export async function createGitRollbackBackup(input: Readonly<{
    context: ScmBackendContext;
    request: CheckpointCodeRollbackRequest;
    rollbackId: string;
}>): Promise<
    | { success: true; backupCheckpointRef: string; commitSha: string; treeSha: string; receipts: readonly ['checkpoint.rollback_backup_captured'] }
    | { success: false; diagnostics: readonly string[]; receipts: readonly [] }
> {
    const availability = resolveRepositoryCheckpointAvailability({ context: input.context });
    if (!availability.available) return { success: false, diagnostics: [availability.reason, availability.message], receipts: [] };

    const scopeDiagnostics = validateGitCheckpointRollbackRequestScope({
        context: input.context,
        request: input.request,
        repoRoot: availability.repoRoot,
    });
    if (scopeDiagnostics.length > 0) return { success: false, diagnostics: scopeDiagnostics, receipts: [] };

    let backupCheckpointRef: string;
    try {
        backupCheckpointRef = buildGitRollbackBackupRef({
            rollbackId: input.rollbackId,
            scopeId: buildGitCheckpointRollbackScopeId({
                repoRoot: availability.repoRoot,
                sessionId: input.request.sessionId,
            }),
        });
    } catch (error) {
        return { success: false, diagnostics: [error instanceof Error ? error.message : 'invalid rollback backup ref'], receipts: [] };
    }

    const temporaryIndex = await createGitCheckpointTemporaryIndex({ cwd: availability.repoRoot });
    if (!temporaryIndex.success) return { success: false, diagnostics: [temporaryIndex.reason, temporaryIndex.error], receipts: [] };

    try {
        const stageAll = await runGitCheckpointCommand({
            cwd: availability.repoRoot,
            args: ['add', '-A', '--', '.'],
            timeoutMs: 10_000,
            env: temporaryIndex.tempIndex.env,
        });
        if (!stageAll.success) {
            const failure = classifyGitCheckpointCommandFailure(stageAll, 'Failed to stage rollback backup checkpoint contents');
            return { success: false, diagnostics: [failure.reason, failure.error], receipts: [] };
        }

        const writeTree = await runGitCheckpointCommand({
            cwd: availability.repoRoot,
            args: ['write-tree'],
            timeoutMs: 5000,
            env: temporaryIndex.tempIndex.env,
        });
        if (!writeTree.success) {
            const failure = classifyGitCheckpointCommandFailure(writeTree, 'Failed to write rollback backup checkpoint tree');
            return { success: false, diagnostics: [failure.reason, failure.error], receipts: [] };
        }
        const treeSha = writeTree.stdout.trim();
        if (!treeSha) return { success: false, diagnostics: ['Failed to write rollback backup checkpoint tree'], receipts: [] };

        const commitTree = await runGitCheckpointCommand({
            cwd: availability.repoRoot,
            args: ['commit-tree', treeSha],
            stdin: [
                'Happier checkpoint rollback backup',
                '',
                `Session: ${input.request.sessionId}`,
                `Turn: ${input.request.turnId}`,
                `Rollback: ${input.rollbackId}`,
            ].join('\n'),
            timeoutMs: 5000,
            env: {
                ...temporaryIndex.tempIndex.env,
                ...CHECKPOINT_COMMIT_AUTHOR_ENV,
            },
        });
        if (!commitTree.success) {
            const failure = classifyGitCheckpointCommandFailure(commitTree, 'Failed to create rollback backup checkpoint commit');
            return { success: false, diagnostics: [failure.reason, failure.error], receipts: [] };
        }
        const commitSha = commitTree.stdout.trim();
        if (!commitSha) return { success: false, diagnostics: ['Failed to create rollback backup checkpoint commit'], receipts: [] };

        const updateRef = await runGitCheckpointCommand({
            cwd: availability.repoRoot,
            args: ['update-ref', backupCheckpointRef, commitSha],
            timeoutMs: 5000,
        });
        if (!updateRef.success) {
            const failure = classifyGitCheckpointCommandFailure(updateRef, 'Failed to update rollback backup checkpoint ref');
            return { success: false, diagnostics: [failure.reason, failure.error], receipts: [] };
        }

        return {
            success: true,
            backupCheckpointRef,
            commitSha,
            treeSha,
            receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.backupCaptured],
        };
    } finally {
        await temporaryIndex.tempIndex.cleanup();
    }
}

async function findStoredStashRef(input: Readonly<{
    cwd: string;
    message: string;
}>): Promise<string | null> {
    const list = await runGitCheckpointCommand({
        cwd: input.cwd,
        args: ['stash', 'list'],
        timeoutMs: 5000,
        maxOutputBytes: 512 * 1024,
    });
    if (!list.success) return null;
    const row = list.stdout
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line.includes(input.message));
    if (!row) return null;
    const colonIndex = row.indexOf(':');
    return colonIndex > 0 ? row.slice(0, colonIndex) : null;
}

export async function createGitRollbackStash(input: Readonly<{
    context: ScmBackendContext;
    request: CheckpointCodeRollbackRequest;
    rollbackId: string;
}>): Promise<
    | { success: true; gitStashRef: string; diagnostics: readonly string[] }
    | { success: false; diagnostics: readonly string[]; receipts: readonly ['checkpoint.rollback_aborted'] }
> {
    const availability = resolveRepositoryCheckpointAvailability({ context: input.context });
    if (!availability.available) {
        return {
            success: false,
            diagnostics: [availability.reason, availability.message],
            receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.aborted],
        };
    }

    const scopeDiagnostics = validateGitCheckpointRollbackRequestScope({
        context: input.context,
        request: input.request,
        repoRoot: availability.repoRoot,
    });
    if (scopeDiagnostics.length > 0) {
        return {
            success: false,
            diagnostics: scopeDiagnostics,
            receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.aborted],
        };
    }

    const message = `Happier rollback backup session=${input.request.sessionId} turn=${input.request.turnId} rollback=${input.rollbackId}`;
    const created = await runGitCheckpointCommand({
        cwd: availability.repoRoot,
        args: ['stash', 'create', message],
        timeoutMs: 10_000,
        maxOutputBytes: 512 * 1024,
        env: CHECKPOINT_COMMIT_AUTHOR_ENV,
    });
    if (!created.success) {
        const failure = classifyGitCheckpointCommandFailure(created, 'Failed to create rollback Git stash');
        return {
            success: false,
            diagnostics: [failure.reason, failure.error],
            receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.aborted],
        };
    }

    const stashCommit = created.stdout.trim();
    if (!stashCommit) {
        return {
            success: false,
            diagnostics: ['rollback_git_stash_no_tracked_changes'],
            receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.aborted],
        };
    }

    const stored = await runGitCheckpointCommand({
        cwd: availability.repoRoot,
        args: ['stash', 'store', '-m', message, stashCommit],
        timeoutMs: 10_000,
        maxOutputBytes: 512 * 1024,
        env: CHECKPOINT_COMMIT_AUTHOR_ENV,
    });
    if (!stored.success) {
        const failure = classifyGitCheckpointCommandFailure(stored, 'Failed to store rollback Git stash');
        return {
            success: false,
            diagnostics: [failure.reason, failure.error],
            receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.aborted],
        };
    }

    return {
        success: true,
        gitStashRef: await findStoredStashRef({ cwd: availability.repoRoot, message }) ?? 'stash@{0}',
        diagnostics: [],
    };
}

async function readChangedPaths(input: Readonly<{
    cwd: string;
    expectedStartRef: string;
    expectedFinalRef: string;
}>): Promise<
    | { success: true; paths: string[]; submodulePaths: string[]; textChanges: Map<string, "added" | "modified" | "deleted"> }
    | { success: false; diagnostics: readonly string[] }
> {
    const result = await runGitCheckpointCommand({
        cwd: input.cwd,
        args: ['diff', '--raw', '-z', '--ignore-submodules=none', input.expectedStartRef, input.expectedFinalRef],
        timeoutMs: 10_000,
    });
    if (!result.success) {
        const failure = classifyGitCheckpointCommandFailure(result, 'Failed to read checkpoint rollback paths');
        return { success: false, diagnostics: [failure.reason, failure.error] };
    }

    const fields = result.stdout.split('\0');
    const invalid = { success: false, diagnostics: ['Invalid checkpoint rollback path inventory'] } as const;
    if (fields.pop() !== '') return invalid;
    const paths: string[] = [];
    const submodulePaths: string[] = [];
    const textChanges = new Map<string, 'added' | 'modified' | 'deleted'>();
    for (let index = 0; index < fields.length;) {
        const header = /^:([0-7]{6}) ([0-7]{6}) [a-f0-9]+ [a-f0-9]+ ([A-Z])[0-9]*$/.exec(fields[index++] ?? '');
        if (!header) return invalid;
        const source = fields[index++];
        const path = header[3] === 'R' || header[3] === 'C' ? fields[index++] : source;
        if (!source || !path) return invalid;
        if (header[3] === 'R') paths.push(source);
        paths.push(path);
        const [oldMode, newMode, status] = header.slice(1);
        if (status === 'M' && oldMode === newMode && (oldMode === '100644' || oldMode === '100755')) {
            textChanges.set(path, 'modified');
        } else if (status === 'A' && newMode === '100644') {
            textChanges.set(path, 'added');
        } else if (status === 'D' && oldMode === '100644') {
            textChanges.set(path, 'deleted');
        }
        if (header[1] === '160000' || header[2] === '160000') submodulePaths.push(path);
    }
    return { success: true, paths, submodulePaths, textChanges };
}

async function readSelectedTurn(cwd: string, request: CheckpointCodeRollbackRequest): Promise<TurnChangeSet | null> {
    const scopeId = buildGitCheckpointRollbackScopeId({ repoRoot: cwd, sessionId: request.sessionId });
    try {
        const turn = await readRepositoryCheckpointTurnEvidence({ cwd, scopeId, turnId: request.turnId });
        const checkpoint = turn?.repositoryCheckpoint;
        return turn?.sessionId === request.sessionId && turn.turnId === request.turnId
            && checkpoint?.scopeId === scopeId && checkpoint.startRef === request.expectedStartRef
            && checkpoint.finalRef === request.expectedFinalRef ? turn : null;
    } catch {
        return null;
    }
}

async function readUnattributedCheckpointPaths(input: Readonly<{
    cwd: string;
    request: CheckpointCodeRollbackRequest;
    turn: TurnChangeSet | null;
    inventory: Extract<Awaited<ReturnType<typeof readChangedPaths>>, { success: true }>;
}>): Promise<readonly string[]> {
    const { cwd, request, turn, inventory } = input;
    if (!turn || inventory.paths.length === 0) return inventory.paths;

    const { evidenceByFilePath } = projectChangedFilesAttribution({
        sessionId: request.sessionId, turns: [turn], evidenceScope: 'agent_reported', repoRootPath: cwd,
    });
    const unattributedPaths: string[] = [];
    for (const path of inventory.paths) {
        const kind = inventory.textChanges.get(path);
        const evidence = evidenceByFilePath.get(path);
        if (!kind || path.includes('\uFFFD') || !evidence?.length) {
            unattributedPaths.push(path);
            continue;
        }
        const [before, after] = await Promise.all([
            kind === 'added' ? '' : readCheckpointTextBlob(cwd, request.expectedStartRef, path),
            kind === 'deleted' ? '' : readCheckpointTextBlob(cwd, request.expectedFinalRef, path),
        ]);
        const proven = before !== null && after !== null
            && (kind === 'modified' || (kind === 'added' ? evidence[0]?.changeKind === kind : evidence.at(-1)?.changeKind === kind))
            && replayCheckpointFileEdits(before, evidence) === after;
        if (!proven) unattributedPaths.push(path);
    }
    return unattributedPaths;
}

async function canCompareOnlyTurnPaths(cwd: string, request: CheckpointCodeRollbackRequest, selected: TurnChangeSet | null): Promise<boolean> {
    const scopeId = buildGitCheckpointRollbackScopeId({ repoRoot: cwd, sessionId: request.sessionId });
    try {
        const checkpoint = selected?.repositoryCheckpoint;
        if (!selected || checkpoint?.contentConfidence !== 'exact'
            || checkpoint.attributionScope !== 'no_happier_checkpoint_overlap_observed') return false;

        const knownFinalRefs = new Set([request.expectedFinalRef]);
        for await (const turn of iterateRepositoryCheckpointTurnEvidence({ cwd, scopeId, excludeTurnId: selected.turnId })) {
            const other = turn.repositoryCheckpoint;
            if (turn.sessionId !== request.sessionId || other?.scopeId !== scopeId) continue;
            // Runtime sequences can restart on resume. A conflicting timestamp leaves the order uncertain.
            if ((turn.derivedAt >= selected.derivedAt || compareTurnChangeSetChronology(turn, selected) >= 0)
                && (turn.files.length > 0 || other.contentConfidence !== 'exact')) return false;
            if (other.finalRef) knownFinalRefs.add(other.finalRef);
        }

        // A final checkpoint can outlive a failed evidence write. Its order and delta are unknown.
        const refs = await runGitCheckpointCommand({
            cwd, args: ['for-each-ref', '--format=%(refname)', buildRepositoryCheckpointScopePrefix(scopeId)],
        });
        if (!refs.success) return false;
        const matcher = createRepositoryCheckpointScopeMatcher(scopeId);
        return refs.stdout.split('\n').every(ref => knownFinalRefs.has(ref) || matcher.parseRef(ref)?.phase !== 'turn-final');
    } catch {
        // Missing or unreadable evidence keeps the whole-worktree comparison.
        return false;
    }
}

async function compareCurrentWorktreeToExpectedFinal(input: Readonly<{
    cwd: string;
    request: CheckpointCodeRollbackRequest;
    changedPaths: readonly string[];
    turn: TurnChangeSet | null;
}>): Promise<
    | { success: true; diverged: boolean }
    | { success: false; diagnostics: readonly string[] }
> {
    const expectedTree = await runGitCheckpointCommand({
        cwd: input.cwd,
        args: ['rev-parse', `${input.request.expectedFinalRef}^{tree}`],
        timeoutMs: 5000,
    });
    if (!expectedTree.success) {
        const failure = classifyGitCheckpointCommandFailure(expectedTree, 'Failed to read expected checkpoint final tree');
        return { success: false, diagnostics: [failure.reason, failure.error] };
    }
    const expectedTreeSha = expectedTree.stdout.trim();
    if (!expectedTreeSha) return { success: false, diagnostics: ['Failed to read expected checkpoint final tree'] };

    const temporaryIndex = await createGitCheckpointTemporaryIndex({ cwd: input.cwd });
    if (!temporaryIndex.success) return { success: false, diagnostics: [temporaryIndex.reason, temporaryIndex.error] };

    try {
        const stageCurrent = await runGitCheckpointCommand({
            cwd: input.cwd,
            args: ['add', '-A', '--', '.'],
            timeoutMs: 10_000,
            env: temporaryIndex.tempIndex.env,
        });
        if (!stageCurrent.success) {
            const failure = classifyGitCheckpointCommandFailure(stageCurrent, 'Failed to stage current rollback candidate contents');
            return { success: false, diagnostics: [failure.reason, failure.error] };
        }

        const currentTree = await runGitCheckpointCommand({
            cwd: input.cwd,
            args: ['write-tree'],
            timeoutMs: 5000,
            env: temporaryIndex.tempIndex.env,
        });
        if (!currentTree.success) {
            const failure = classifyGitCheckpointCommandFailure(currentTree, 'Failed to write current rollback candidate tree');
            return { success: false, diagnostics: [failure.reason, failure.error] };
        }
        const currentTreeSha = currentTree.stdout.trim();
        if (!currentTreeSha) return { success: false, diagnostics: ['Failed to write current rollback candidate tree'] };

        if (currentTreeSha === expectedTreeSha) return { success: true, diverged: false };
        // Paths that did not survive the command's UTF-8 output cannot be compared by name.
        if (input.changedPaths.length === 0 || input.changedPaths.some(path => path.includes('\uFFFD'))
            || !await canCompareOnlyTurnPaths(input.cwd, input.request, input.turn)) {
            return { success: true, diverged: true };
        }

        const since = await readChangedPaths({ cwd: input.cwd, expectedStartRef: expectedTreeSha, expectedFinalRef: currentTreeSha });
        if (!since.success) return since;
        const turnPaths = new Set(input.changedPaths);
        return { success: true, diverged: since.paths.some(path => turnPaths.has(path)) };
    } finally {
        await temporaryIndex.tempIndex.cleanup();
    }
}

export async function applyGitCheckpointReversePatch(input: Readonly<{
    context: ScmBackendContext;
    request: CheckpointCodeRollbackRequest;
    withBackup: CheckpointRollbackApplyContext['withBackup'];
}>): Promise<CheckpointCodeRollbackResult> {
    const availability = resolveRepositoryCheckpointAvailability({ context: input.context });
    if (!availability.available) {
        return {
            status: 'unavailable',
            changedPaths: [],
            skippedPaths: [],
            receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.aborted],
            diagnostics: [availability.reason, availability.message],
        };
    }

    const scopeDiagnostics = validateGitCheckpointRollbackRequestScope({
        context: input.context,
        request: input.request,
        repoRoot: availability.repoRoot,
    });
    if (scopeDiagnostics.length > 0) {
        return {
            status: 'unavailable',
            changedPaths: [],
            skippedPaths: [],
            receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.aborted],
            diagnostics: scopeDiagnostics,
        };
    }

    const inventory = await readChangedPaths({
        cwd: availability.repoRoot,
        expectedStartRef: input.request.expectedStartRef,
        expectedFinalRef: input.request.expectedFinalRef,
    });
    if (!inventory.success || inventory.submodulePaths.length > 0) {
        return await input.withBackup(async () => ({
            status: 'unavailable',
            changedPaths: [],
            skippedPaths: inventory.success ? inventory.paths : [],
            receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.aborted],
            diagnostics: inventory.success
                ? inventory.submodulePaths.map(path => `Checkpoint rollback cannot restore submodule: ${path}`)
                : inventory.diagnostics,
        }));
    }
    const changedPaths = inventory.paths;

    const diff = await runGitCheckpointCommand({
        cwd: availability.repoRoot,
        args: ['diff', '--binary', input.request.expectedFinalRef, input.request.expectedStartRef],
        timeoutMs: 10_000,
        maxOutputBytes: 4 * 1024 * 1024,
    });
    if (!diff.success) {
        const failure = classifyGitCheckpointCommandFailure(diff, 'Failed to compute checkpoint rollback reverse patch');
        return await input.withBackup(async () => ({
            status: 'unavailable',
            changedPaths: [],
            skippedPaths: [],
            receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.aborted],
            diagnostics: [failure.reason, failure.error],
        }));
    }
    if (hasGitBinaryPatchMarker(diff.stdout)) {
        return await input.withBackup(async () => ({
            status: 'unavailable',
            changedPaths: [],
            skippedPaths: changedPaths,
            receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.aborted],
            diagnostics: ['binary_checkpoint_rollback_unsupported'],
        }));
    }

    const turn = await readSelectedTurn(availability.repoRoot, input.request);
    const unattributedPaths = input.request.includeUnattributedChanges === true ? [] : await readUnattributedCheckpointPaths({
        cwd: availability.repoRoot, request: input.request, turn, inventory,
    });
    const reversePatch = diff.stdout;
    const checkAndApply = async (): Promise<CheckpointCodeRollbackResult> => {
        const currentMatchesExpectedFinal = await compareCurrentWorktreeToExpectedFinal({
            cwd: availability.repoRoot,
            request: input.request,
            changedPaths,
            turn,
        });
        if (!currentMatchesExpectedFinal.success) {
            return {
                status: 'unavailable',
                changedPaths: [],
                skippedPaths: changedPaths,
                receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.aborted],
                diagnostics: currentMatchesExpectedFinal.diagnostics,
            };
        }
        if (currentMatchesExpectedFinal.diverged) {
            return {
                status: 'conflict',
                changedPaths: [],
                skippedPaths: changedPaths,
                receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.conflict],
                diagnostics: ['checkpoint_rollback_worktree_diverged'],
            };
        }

        if (unattributedPaths.length > 0) {
            return {
                status: 'conflict',
                changedPaths: [],
                skippedPaths: unattributedPaths,
                receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.conflict],
                diagnostics: [CHECKPOINT_ROLLBACK_UNATTRIBUTED_CHANGES],
            };
        }

        const preflight = await runGitCheckpointCommand({
            cwd: availability.repoRoot,
            args: ['apply', '--check'],
            stdin: reversePatch,
            timeoutMs: 10_000,
            maxOutputBytes: 512 * 1024,
        });
        if (!preflight.success) {
            const failure = classifyGitCheckpointCommandFailure(preflight, 'Checkpoint rollback reverse patch does not apply cleanly');
            return {
                status: 'conflict',
                changedPaths: [],
                skippedPaths: changedPaths,
                receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.conflict],
                diagnostics: [failure.error],
            };
        }

        const apply = await runGitCheckpointCommand({
            cwd: availability.repoRoot,
            args: ['apply'],
            stdin: reversePatch,
            timeoutMs: 10_000,
            maxOutputBytes: 512 * 1024,
        });
        if (!apply.success) {
            const failure = classifyGitCheckpointCommandFailure(apply, 'Checkpoint rollback reverse patch failed');
            return {
                status: 'conflict',
                changedPaths: [],
                skippedPaths: changedPaths,
                receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.conflict],
                diagnostics: [failure.error],
            };
        }

        return {
            status: 'applied',
            changedPaths,
            skippedPaths: [],
            receipts: [CHECKPOINT_ROLLBACK_RECEIPT_IDS.applied],
            diagnostics: [],
        };
    };
    // A confirmation result only reads the worktree. Admitted requests keep the backup before the final check and apply.
    return unattributedPaths.length > 0 ? await checkAndApply() : await input.withBackup(checkAndApply);
}
