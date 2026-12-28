import type { ReviewCommentListActionRequestV1, ReviewCommentListRequestV1 } from './actions.js';
import type { ReviewCommentActorRefV1 } from './v1.js';
import type { ReviewCommentV1 } from './v1.js';
import { isSameReviewEngineV1, readReviewRoundReviewerEngineV1, type ReviewRoundEngineRosterV1 } from '../reviewArtifactV1.js';

export type ReviewCommentQueryRecordV1 = Pick<ReviewCommentV1, 'reviewId' | 'roundOrdinal' | 'appearances' | 'workspace' | 'workspaceId' | 'projectId' | 'sessionId' | 'runId' | 'engineId' | 'state' | 'flags' | 'tombstone' | 'author' | 'metadata' | 'findingSeverity' | 'id' | 'updatedAt' | 'serverRevision'> & Readonly<{ anchor: Readonly<{ kind?: ReviewCommentV1['anchor']['kind']; filePath?: string; folderPath?: string }> }>;

export type ReviewCommentCanonicalFilters = Readonly<{
    reviewId?: string;
    commentIds?: readonly string[];
    roundOrdinal?: number;
    projectId?: string;
    workspace?: ReviewCommentV1["workspace"];
    workspaceId?: string;
    sessionId?: string;
    runId?: string;
    engineId?: string;
    states: readonly string[];
    authorKind?: string;
    authorId?: string;
    filePath?: string;
    folderPath?: string;
    severity?: string;
    findingSeverity?: ReviewCommentV1['findingSeverity'];
    taxonomyIds: readonly string[];
    includeHistory: boolean;
}>;

export function canonicalReviewCommentListFilters(
    filters: ReviewCommentListRequestV1,
): ReviewCommentCanonicalFilters {
    const normalized = normalizeReviewCommentListFilters(filters);
    return {
        reviewId: normalized.reviewId,
        commentIds: normalized.commentIds === undefined ? undefined : [...new Set(normalized.commentIds)].sort(),
        roundOrdinal: normalized.roundOrdinal,
        projectId: normalized.projectId,
        workspace: normalized.workspace ? { machineId: normalized.workspace.machineId, path: normalized.workspace.path } : undefined,
        workspaceId: normalized.workspaceId,
        sessionId: normalized.sessionId,
        runId: normalized.runId,
        engineId: normalized.engineId,
        states: [...normalized.states].sort(),
        authorKind: normalized.authorKind,
        authorId: normalized.authorId,
        filePath: normalized.filePath,
        folderPath: normalized.folderPath,
        severity: normalized.severity,
        findingSeverity: normalized.findingSeverity,
        taxonomyIds: [...(normalized.taxonomyIds ?? [])].sort(),
        includeHistory: normalized.includeHistory,
    };
}

export function reviewCommentActorIdentityV1(actor: ReviewCommentActorRefV1): string {
    if (actor.kind === "plugin") return actor.pluginId;
    if (actor.kind === "agent" || actor.kind === "executionRun") return actor.agentId;
    if (actor.kind === "workflow") return actor.runId;
    return actor.userId;
}

function isHistoryComment(comment: ReviewCommentQueryRecordV1): boolean {
    return comment.state === "resolved"
        || comment.state === "dismissed"
        || comment.flags.redacted === true
        || Boolean(comment.tombstone);
}

export function normalizeReviewCommentListFilters(
    filters: ReviewCommentListRequestV1,
): ReviewCommentListRequestV1 {
    return {
        ...filters,
        states: [...(filters.states ?? [])],
        includeHistory: filters.includeHistory ?? false,
        limit: filters.limit ?? 50,
    };
}

/** A thread keeps its share as the list is paged or its order changes. */
export function matchesReviewCommentCheckerShareV1(
    { threadId }: Pick<ReviewCommentV1, 'threadId'>,
    share: NonNullable<ReviewCommentListActionRequestV1['checkerShare']>,
): boolean {
    let hash = 2166136261;
    for (let index = 0; index < threadId.length; index += 1) {
        hash = Math.imul(hash ^ threadId.charCodeAt(index), 16777619);
    }
    return (hash >>> 0) % share.count === share.index;
}

export function compareReviewCommentListOrder(left: Pick<ReviewCommentV1, 'id' | 'updatedAt' | 'serverRevision'>, right: Pick<ReviewCommentV1, 'id' | 'updatedAt' | 'serverRevision'>): number {
    if (left.updatedAt !== right.updatedAt) return right.updatedAt - left.updatedAt;
    if (left.serverRevision !== right.serverRevision) return right.serverRevision - left.serverRevision;
    return right.id.localeCompare(left.id);
}

function matchesFolderFilter(comment: ReviewCommentQueryRecordV1, folderPath: string): boolean {
    const anchor = comment.anchor;
    if ("folderPath" in anchor) return anchor.folderPath === folderPath;
    if (typeof anchor.filePath === 'string') return anchor.filePath === folderPath || anchor.filePath.startsWith(`${folderPath}/`);
    return false;
}

export function matchesReviewCommentListFilters(
    comment: ReviewCommentQueryRecordV1,
    filters: ReviewCommentListRequestV1,
): boolean {
    return createReviewCommentListPredicate(filters)(comment);
}

/** A reader that opened the Review gives its rounds, so an engine is the one that held the slot then. */
export function createReviewCommentListPredicate(
    filters: ReviewCommentListRequestV1,
    rounds?: readonly ReviewRoundEngineRosterV1[],
): (comment: ReviewCommentQueryRecordV1) => boolean {
    const normalized = normalizeReviewCommentListFilters(filters);
    const commentIds = normalized.commentIds === undefined ? undefined : new Set(normalized.commentIds);
    const states = new Set(normalized.states);
    const taxonomyIds = new Set(normalized.taxonomyIds);
    const reportedByEngine = (comment: ReviewCommentQueryRecordV1, appearance: NonNullable<ReviewCommentV1['appearances']>[number], engineId: string) => {
        const held = readReviewRoundReviewerEngineV1(rounds, appearance.roundOrdinal, appearance.reviewerId);
        return held ? isSameReviewEngineV1(held, engineId) : comment.engineId === engineId || appearance.reviewerId === engineId;
    };
    return (comment) => {
        if (commentIds !== undefined && !commentIds.has(comment.id)) return false;
        if (normalized.reviewId && comment.reviewId !== normalized.reviewId) return false;
        const appearanceScope = comment.reviewId && (normalized.roundOrdinal || normalized.runId || normalized.sessionId || normalized.engineId);
        if (normalized.roundOrdinal && !comment.reviewId) return false;
        if (normalized.workspaceId && comment.workspaceId !== normalized.workspaceId) return false;
        if (!appearanceScope && normalized.projectId && comment.projectId !== normalized.projectId) return false;
        if (!appearanceScope && normalized.workspace && (comment.workspace?.machineId !== normalized.workspace.machineId
            || comment.workspace?.path !== normalized.workspace.path)) return false;
        if (appearanceScope) {
            const directlyAttached = comment.roundOrdinal !== undefined
                && (!normalized.roundOrdinal || comment.roundOrdinal === normalized.roundOrdinal)
                && (!normalized.runId || comment.runId === normalized.runId)
                && (!normalized.sessionId || comment.sessionId === normalized.sessionId)
                && (!normalized.engineId || comment.engineId === normalized.engineId)
                && (!normalized.workspace || (comment.workspace?.machineId === normalized.workspace.machineId
                    && comment.workspace.path === normalized.workspace.path));
            if (!directlyAttached && !comment.appearances?.some(appearance => (!normalized.runId || appearance.runId === normalized.runId)
                && (!normalized.roundOrdinal || appearance.roundOrdinal === normalized.roundOrdinal)
                && (!normalized.sessionId || appearance.sessionId === normalized.sessionId)
                && (!normalized.engineId || reportedByEngine(comment, appearance, normalized.engineId))
                && (!normalized.workspace || appearance.machineId === normalized.workspace.machineId))) return false;
        } else {
            if (normalized.sessionId && comment.sessionId !== normalized.sessionId) return false;
            if (normalized.runId && comment.runId !== normalized.runId) return false;
            if (normalized.engineId && comment.engineId !== normalized.engineId) return false;
        }
        if (states.size > 0 && !states.has(comment.state)) return false;
        if (!normalized.includeHistory && isHistoryComment(comment)) return false;
        if (normalized.authorKind && comment.author.kind !== normalized.authorKind) return false;
        if (normalized.authorId && reviewCommentActorIdentityV1(comment.author) !== normalized.authorId) return false;
        if (normalized.filePath) {
            const anchor = comment.anchor;
            if (!("filePath" in anchor) || anchor.filePath !== normalized.filePath) return false;
        }
        if (normalized.folderPath && !matchesFolderFilter(comment, normalized.folderPath)) return false;
        if (normalized.severity && comment.metadata?.severity !== normalized.severity) return false;
        if (normalized.findingSeverity && comment.findingSeverity !== normalized.findingSeverity) return false;
        if (
            taxonomyIds.size > 0
            && !comment.metadata?.taxonomyIds?.some((taxonomyId) => taxonomyIds.has(taxonomyId))
        ) {
            return false;
        }
        return true;
    };
}
