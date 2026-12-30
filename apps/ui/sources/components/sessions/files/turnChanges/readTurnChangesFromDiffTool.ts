import { extractCanonicalDiffFiles, readTurnChangeToolMetadataFromToolCall } from '@happier-dev/protocol/sessions/messages/canonicalTurnDiffTool';
import { sourceBelongsToTurnEvidenceScope } from '@happier-dev/protocol/sessions/changes/mergeTurnChangeSets';
import { describeHunkRange, parseUnifiedDiffHunks } from '@happier-dev/protocol/diff/hunks';

import { buildScmFileStatusFromChangeEvidence } from '@/scm/scmEvidenceFileStatus';
import type { ScmFileStatus } from '@/scm/scmStatusFiles';
import type { ReviewCommentAnchor } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import { deriveFileChangeDiff } from '@/sync/domains/session/changes/derivation/deriveFileChangeDiff';

export type TurnChangesFromDiffTool = Readonly<{
    turnId: string;
    /** The files the Agent reported, then the ones only seen changing in the folder. */
    files: readonly ScmFileStatus[];
    /** How many of `files`, from the start, the Agent reported. */
    agentFileCount: number;
    filesDestination: 'workspace' | 'turn';
    /** Checkpoint projection publishes one shared repository-relative identity, including provider evidence. */
    repositoryRelative: boolean;
    repositoryCheckpoint?: NonNullable<ReturnType<typeof readTurnChangeToolMetadataFromToolCall>>['repositoryCheckpoint'];
    firstHunkAnchors: Readonly<Record<string, ReviewCommentAnchor>>;
}>;

/**
 * The turn-end Diff row (the host's recap of a turn's changes, `sessionChangeScope: 'turn'`) as the
 * turn's files: the Agent's own first, each group in the order the turn reported it. A path reported twice
 * keeps its last evidence; one the Agent also edited counts the Agent's lines, not somebody else's in it.
 * Any other tool, or a Diff without turn identity, is not a turn's changes and returns null.
 */
export function readTurnChangesFromDiffTool(tool: Readonly<{ name?: string; input?: unknown; result?: unknown }>): TurnChangesFromDiffTool | null {
    if (tool.name !== 'Diff') return null;
    const metadata = readTurnChangeToolMetadataFromToolCall(tool);
    if (!metadata) return null;
    const byPath = new Map<string, ScmFileStatus>();
    const agentByPath = new Map<string, ScmFileStatus>();
    const checkpointPaths = new Set<string>();
    const anchorsByPath = new Map<string, ReviewCommentAnchor>();
    for (const evidence of extractCanonicalDiffFiles(tool.input, metadata)) {
        const diff = deriveFileChangeDiff(evidence);
        const hunks = diff ? parseUnifiedDiffHunks(diff) : [];
        const file = buildScmFileStatusFromChangeEvidence(evidence, diff, hunks);
        if (sourceBelongsToTurnEvidenceScope(evidence.source, 'agent_reported')) agentByPath.set(evidence.filePath, file);
        if (sourceBelongsToTurnEvidenceScope(evidence.source, 'checkpoint')) {
            checkpointPaths.add(evidence.filePath);
        } else if (checkpointPaths.has(evidence.filePath)) {
            continue;
        }
        byPath.set(evidence.filePath, file);
        const firstHunk = hunks[0];
        const range = firstHunk ? describeHunkRange(firstHunk) : null;
        anchorsByPath.delete(evidence.filePath);
        if (range && range.startLine > 0) {
            anchorsByPath.set(evidence.filePath, { kind: 'diffLine', startLine: range.startLine,
                side: range.side === 'new' ? 'after' : 'before',
                newLine: range.side === 'new' ? range.startLine : null,
                oldLine: range.side === 'old' ? range.startLine : null });
        } else anchorsByPath.delete(evidence.filePath);
    }
    const agentFiles = Array.from(agentByPath, ([path, agent]) => {
        const shown = byPath.get(path) ?? agent;
        return agent.isComplete === false ? shown
            : { ...shown, linesAdded: agent.linesAdded, linesRemoved: agent.linesRemoved, isComplete: agent.isComplete };
    });
    const filesDestination = metadata.repositoryCheckpoint?.unavailableReason === 'not_repo' ? 'workspace' : 'turn';
    return {
        turnId: metadata.turnId,
        filesDestination,
        repositoryRelative: filesDestination === 'turn' && metadata.repositoryCheckpoint !== undefined,
        ...(metadata.repositoryCheckpoint ? { repositoryCheckpoint: metadata.repositoryCheckpoint } : {}),
        files: [...agentFiles, ...Array.from(byPath.values()).filter((file) => !agentByPath.has(file.fullPath))],
        agentFileCount: agentFiles.length,
        firstHunkAnchors: Object.fromEntries(anchorsByPath),
    };
}
