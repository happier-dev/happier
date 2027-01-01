import { normalizeRepositoryFilePath } from '@happier-dev/protocol/sessions/changes/reconcileWithScmSnapshot';
import type { FileChangeEvidence, TurnChangeSet } from '@happier-dev/protocol';

import { sourceBelongsToTurnEvidenceScope } from '@happier-dev/protocol/sessions/changes/mergeTurnChangeSets';
import type { RuntimeTurnChangeSetPublication } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';

import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';

import { readCheckpointTextBlob, replayCheckpointFileEdits } from './replayCheckpointFileEdits';
import type {
    RepositoryCheckpointDiffResult,
    RepositoryCheckpointReceipt,
} from './types';

type TurnRepositoryCheckpoint = NonNullable<TurnChangeSet['repositoryCheckpoint']>;

function toProtocolReceipts(receipts: readonly RepositoryCheckpointReceipt[]): TurnRepositoryCheckpoint['receipts'] {
    return receipts.map((receipt) => ({
        id: receipt.id,
        ...(receipt.ref ? { ref: receipt.ref } : {}),
        ...(receipt.commitSha ? { commitSha: receipt.commitSha } : {}),
        ...(receipt.treeSha ? { treeSha: receipt.treeSha } : {}),
        ...(receipt.phase ? { phase: receipt.phase } : {}),
        ...(typeof receipt.prunedCount === 'number' ? { prunedCount: receipt.prunedCount } : {}),
        ...(receipt.refs ? { refs: [...receipt.refs] } : {}),
    }));
}

export function projectRepositoryCheckpointTurnChangeSet(params: Readonly<{
    providerTurnChangeSet: TurnChangeSet;
    checkpointDiff: RepositoryCheckpointDiffResult;
    repoRootPath: string;
    scopeId: string;
    startRef?: string;
    finalRef?: string;
    /** Last commit added to the Session checkout’s HEAD reflog during the turn. */
    turnCommitSha?: string;
}>): TurnChangeSet {
    const repositoryCheckpoint: TurnRepositoryCheckpoint = {
        version: 1,
        scopeId: params.scopeId,
        ...(params.startRef ? { startRef: params.startRef } : {}),
        ...(params.finalRef ? { finalRef: params.finalRef } : {}),
        ...(params.turnCommitSha ? { turnCommitSha: params.turnCommitSha } : {}),
        baseRefSource: params.checkpointDiff.success
            ? params.checkpointDiff.baseRefSource
            : params.checkpointDiff.baseRefSource,
        contentConfidence: params.checkpointDiff.contentConfidence,
        attributionScope: params.checkpointDiff.attributionScope,
        receipts: toProtocolReceipts(params.checkpointDiff.receipts),
        ...(!params.checkpointDiff.success ? { unavailableReason: params.checkpointDiff.reason } : {}),
    };

    const repoRootPath = expandHomeDirPath(params.repoRootPath.trim());
    const normalizePath = (path: string) => normalizeCheckpointEvidencePath(path, repoRootPath);
    const files = params.checkpointDiff.success
        ? [...params.providerTurnChangeSet.files, ...params.checkpointDiff.files]
        : params.providerTurnChangeSet.files;

    return {
        ...params.providerTurnChangeSet,
        // Keep selectable evidence from both sources. Their shared repository identity,
        // not the provider's absolute spelling, keys the existing content/stat merger.
        files: files.map((file) => {
            const filePath = normalizePath(file.filePath);
            const previousFilePath = typeof file.previousFilePath === 'string' ? normalizePath(file.previousFilePath) : file.previousFilePath;
            if (filePath === file.filePath && previousFilePath === file.previousFilePath) return file;
            return { ...file, filePath, ...(typeof previousFilePath === 'string' ? { previousFilePath } : {}) };
        }),
        repositoryCheckpoint,
    };
}


function normalizeCheckpointEvidencePath(path: string, repoRootPath: string): string {
    return normalizeRepositoryFilePath(expandHomeDirPath(path.trim()), repoRootPath);
}

type OrderedFileEdit = NonNullable<RuntimeTurnChangeSetPublication['fileEdits']>[number];

/** Express the vendor's instructions as the existing before/after evidence pair.
 * This only reads the start blob. Undo still compares the result to the final checkpoint.
 */
export async function projectCheckpointTextEdits(params: Readonly<{
    turnChangeSet: TurnChangeSet;
    checkpointFiles: readonly FileChangeEvidence[];
    fileEdits: readonly OrderedFileEdit[];
    repoRoot: string;
    startCommit: string;
}>): Promise<TurnChangeSet> {
    const editsByPath = new Map<string, OrderedFileEdit[]>();
    for (const edit of params.fileEdits) {
        if (!sourceBelongsToTurnEvidenceScope(edit.source, 'agent_reported')) continue;
        const path = normalizeCheckpointEvidencePath(edit.filePath, params.repoRoot);
        const edits = editsByPath.get(path) ?? [];
        const previous = edits.at(-1);
        // The native edit result and normalized tool arguments can describe the same call.
        if (edit.source === 'provider_native' && edit.providerMessageId
            && previous?.source === 'provider_tool' && previous.providerMessageId === edit.providerMessageId) {
            edits[edits.length - 1] = edit;
        } else {
            edits.push(edit);
        }
        editsByPath.set(path, edits);
    }
    const checkpointTextPaths = new Set(params.checkpointFiles
        .filter(file => file.changeKind === 'modified' && file.confidence === 'exact' && !file.binary)
        .map(file => file.filePath));
    const projectedPaths = new Set<string>();
    const files: FileChangeEvidence[] = [];
    for (const file of params.turnChangeSet.files) {
        const edits = editsByPath.get(file.filePath);
        if (!checkpointTextPaths.has(file.filePath) || !edits || !sourceBelongsToTurnEvidenceScope(file.source, 'agent_reported')) {
            files.push(file);
            continue;
        }
        if (projectedPaths.has(file.filePath)) continue;
        const only = edits.length === 1 ? edits[0] : undefined;
        if (only && !only.match && only.confidence === file.confidence && only.unifiedDiff === file.unifiedDiff) {
            if (only.oldText === file.oldText && only.newText === file.newText) {
                files.push(file);
                continue;
            }
            if (only.unifiedDiff && only.oldText === undefined && only.newText === undefined) {
                files.push({ ...file, oldText: undefined, newText: undefined });
                continue;
            }
        }
        const oldText = await readCheckpointTextBlob(params.repoRoot, params.startCommit, file.filePath);
        const newText = oldText === null ? null : replayCheckpointFileEdits(oldText, edits);
        projectedPaths.add(file.filePath);
        if (oldText === null || newText === null) {
            files.push({ ...file, confidence: 'best_effort' });
        } else {
            files.push({ ...file, unifiedDiff: undefined, oldText, newText, confidence: 'exact' });
        }
    }
    return { ...params.turnChangeSet, files };
}
