import type { CodeLinesExternalScrollView } from '@/components/ui/code/view/CodeLinesViewCore';
import * as React from 'react';
import { View } from 'react-native';

import type { ChangedFilesReviewLineTarget } from './ChangedFilesReviewNavigation';
import type { ReviewCommentDraft } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { ChangedFilesReviewDiffBlock, type ChangedFilesReviewDiffBlockProps } from '@/components/workspaces/scm/review/ChangedFilesReviewDiffBlock';
import type { ChangedFilesReviewDiffStateSource } from '@/components/workspaces/scm/review/ChangedFilesReviewDiffStore';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import type { ChangedFilesReviewFindModel } from './useChangedFilesReviewFind';
import type { ChangedFilesReviewHunkReviewSource } from './changedFilesReviewHunkReviewSource';
import type { CapturedFileByPath } from '@/components/sessions/files/comparison/useCapturedFileByPath';
import { ReviewCommentCard } from '@/components/reviews/ReviewCommentCard';
import { ReviewFindingAnchor, ReviewFindingAnchorContext } from '@/components/reviews/ReviewFindingAnchor';
import { buildReviewCommentLabels } from '@/components/reviews/sessionSurfaceLabels';

const EMPTY_REVIEW_COMMENT_DRAFTS: readonly ReviewCommentDraft[] = [];
const EMPTY_REVIEW_COMMENTS: readonly ReviewCommentV1[] = [];
const EMPTY_REVIEW_COMMENT_DRAFTS_BY_FILE_PATH: ReadonlyMap<string, readonly ReviewCommentDraft[]> = new Map();

type DiffFileFacts = Pick<ChangedFilesReviewDiffBlockProps, 'isBinaryContent' | 'estimatedChangedLines' | 'onOpenFile' | 'imageCompare' | 'snapshotSignature' | 'presentationStyleOverride'>;

export function useChangedFilesReviewDiffBlockRenderer(input: Readonly<{
    theme: any;
    sessionId: string;
    workspaceScope?: WorkspaceScopeBase | null;
    diffStateSource: ChangedFilesReviewDiffStateSource;
    onRetryDiff?: ChangedFilesReviewDiffBlockProps['onRetryDiff'];
    reviewCommentsEnabled?: boolean;
    reviewCommentDrafts?: readonly ReviewCommentDraft[];
    reviewComments?: readonly ReviewCommentV1[];
    capturedFileByPath?: CapturedFileByPath | null;
    onUpsertReviewCommentDraft?: (draft: ReviewCommentDraft) => void | Promise<void>;
    onDeleteReviewCommentDraft?: (commentId: string) => void;
    onReviewCommentError?: (message: string) => void;
    onScrollToLine?: (windowY: number) => void;
    externalScrollView?: CodeLinesExternalScrollView;
    lineTarget?: ChangedFilesReviewLineTarget | null;
    findModel?: ChangedFilesReviewFindModel;
    findActive?: boolean;
    /** Diffs drawn edge to edge under their file header (the comparison stream), not as inset cards. */
    flat?: boolean;
    evidenceOnly?: boolean;
    hunkNotes?: ChangedFilesReviewDiffBlockProps['hunkNotes'];
    /** Keep / Discard rows on every file's changes (one checkout, one discard owner). */
    hunkReviewSource?: ChangedFilesReviewHunkReviewSource;
}>): (path: string, fileFacts: DiffFileFacts) => React.ReactNode {
    const {
        theme,
        sessionId,
        workspaceScope,
        diffStateSource,
        reviewCommentsEnabled,
        reviewCommentDrafts,
        onUpsertReviewCommentDraft,
        onDeleteReviewCommentDraft,
        onReviewCommentError,
        onScrollToLine,
        externalScrollView,
        lineTarget,
    } = input;
    const flat = input.flat === true;
    const openFinding = React.useContext(ReviewFindingAnchorContext);
    const hunkReviewSource = input.hunkReviewSource;
    const currentPathByPreviousPath = React.useMemo(() => new Map(
        [...(input.capturedFileByPath?.values() ?? [])].flatMap(file => file.previousPath ? [[file.previousPath, file.path] as const] : []),
    ), [input.capturedFileByPath]);
    const commentsByPath = React.useMemo(() => {
        const result = new Map<string, ReviewCommentV1[]>();
        for (const comment of input.reviewComments ?? []) {
            if (comment.parentCommentId || !('filePath' in comment.anchor)) continue;
            const path = comment.anchor.kind === 'file' || ('side' in comment.anchor && comment.anchor.side === 'before')
                ? currentPathByPreviousPath.get(comment.anchor.filePath) ?? comment.anchor.filePath
                : comment.anchor.filePath;
            const comments = result.get(path);
            if (comments) comments.push(comment);
            else result.set(path, [comment]);
        }
        return result;
    }, [input.reviewComments, currentPathByPreviousPath]);

    const reviewCommentDraftsByDiffFilePath = React.useMemo(() => {
        if (reviewCommentsEnabled !== true || !reviewCommentDrafts || reviewCommentDrafts.length === 0) {
            return EMPTY_REVIEW_COMMENT_DRAFTS_BY_FILE_PATH;
        }

        const draftsByFilePath = new Map<string, ReviewCommentDraft[]>();
        for (const draft of reviewCommentDrafts) {
            if (draft.source !== 'diff') continue;
            const fileDrafts = draftsByFilePath.get(draft.filePath);
            if (fileDrafts) {
                fileDrafts.push(draft);
                continue;
            }
            draftsByFilePath.set(draft.filePath, [draft]);
        }

        return draftsByFilePath.size > 0
            ? draftsByFilePath
            : EMPTY_REVIEW_COMMENT_DRAFTS_BY_FILE_PATH;
    }, [reviewCommentDrafts, reviewCommentsEnabled]);

    return React.useCallback((path: string, fileFacts: DiffFileFacts) => {
        const fileReviewCommentDrafts = reviewCommentDraftsByDiffFilePath.get(path)
            ?? EMPTY_REVIEW_COMMENT_DRAFTS;
        const imageCompare = fileFacts.imageCompare ?? null;
        const fileComments = commentsByPath.get(path) ?? EMPTY_REVIEW_COMMENTS;
        const block = (
            <ChangedFilesReviewDiffBlock
                theme={theme}
                sessionId={sessionId}
                snapshotSignature={fileFacts.snapshotSignature}
                workspaceScope={workspaceScope ?? null}
                filePath={path}
                previousFilePath={input.capturedFileByPath?.get(path)?.previousPath}
                isBinaryContent={fileFacts.isBinaryContent}
                estimatedChangedLines={fileFacts.estimatedChangedLines}
                presentationStyleOverride={fileFacts.presentationStyleOverride}
                diffStateSource={diffStateSource}
                onRetryDiff={input.onRetryDiff}
                reviewCommentsEnabled={reviewCommentsEnabled === true}
                reviewCommentDrafts={fileReviewCommentDrafts}
                reviewComments={fileComments}
                onUpsertReviewCommentDraft={onUpsertReviewCommentDraft}
                onDeleteReviewCommentDraft={onDeleteReviewCommentDraft}
                onReviewCommentError={onReviewCommentError}
                onScrollToLine={onScrollToLine}
                externalScrollView={externalScrollView}
                scrollToLineId={lineTarget?.filePath === path ? lineTarget.lineId : undefined}
                findModel={input.findModel}
                findActive={input.findActive}
                flat={flat}
                evidenceOnly={input.evidenceOnly}
                hunkNotes={input.hunkNotes}
                imageCompare={imageCompare}
                onOpenFile={fileFacts.onOpenFile}
                hunkReviewSource={hunkReviewSource}
            />
        );
        const fileNotes = fileComments.filter(comment => comment.anchor.kind === 'file');
        if (fileNotes.length === 0) return block;
        const labels = buildReviewCommentLabels();
        return <View>{fileNotes.map(comment => openFinding && comment.finding
            ? <ReviewFindingAnchor key={comment.id} comment={comment} onOpen={openFinding} />
            : <ReviewCommentCard key={comment.id} comment={comment} serverId={workspaceScope?.serverId} labels={labels} />)}{block}</View>;
    }, [
        diffStateSource,
        flat,
        input.evidenceOnly,
        input.hunkNotes,
        hunkReviewSource,
        input.findModel,
        input.findActive,
        input.onRetryDiff,
        onDeleteReviewCommentDraft,
        onReviewCommentError,
        onScrollToLine,
        externalScrollView,
        lineTarget,
        onUpsertReviewCommentDraft,
        reviewCommentDraftsByDiffFilePath,
        commentsByPath,
        openFinding,
        input.capturedFileByPath,
        reviewCommentsEnabled,
        sessionId,
        theme,
        workspaceScope,
    ]);
}
