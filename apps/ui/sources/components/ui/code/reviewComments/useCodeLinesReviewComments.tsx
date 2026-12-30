import * as React from 'react';
import { View } from 'react-native';

import type { CodeLine, CodeLineCommentTarget } from '@/components/ui/code/model/codeLineTypes';
import { t } from '@/text';
import type { ReviewCommentDraft, ReviewCommentSource } from '@/sync/domains/input/reviewComments/reviewCommentTypes';

import {
    buildReviewCommentDraftFromCodeLine,
    buildReviewCommentDraftFromCodeLineRange,
    resolveReviewCommentRangeSide,
} from './buildReviewCommentDraftFromCodeLine';
import { resolveCodeLineAnchor } from './resolveCodeLineAnchor';
import { ReviewCommentInlineComposer } from './ReviewCommentInlineComposer';
import { reviewCommentSlot } from './ReviewCommentDraftFrame';
import { ReviewCommentSavedDrafts } from './ReviewCommentSavedDrafts';

function buildDraftsByResolvedLineId(params: Readonly<{
    filePath: string;
    source: ReviewCommentSource;
    lines: readonly CodeLine[];
    drafts: readonly ReviewCommentDraft[];
}>): Map<string, ReviewCommentDraft[]> {
    const map = new Map<string, ReviewCommentDraft[]>();
    for (const draft of params.drafts) {
        if (draft.filePath !== params.filePath || draft.source !== params.source) continue;
        const resolution = resolveCodeLineAnchor({ filePath: params.filePath, source: params.source, lines: params.lines, anchor: draft.anchor });
        const lineId = resolution.lines[resolution.lines.length - 1]?.id;
        if (!lineId) continue;

        const existing = map.get(lineId);
        if (existing) existing.push(draft);
        else map.set(lineId, [draft]);
    }

    return map;
}

/**
 * Isolated leaf owning inline comment text and save state so keystrokes render only
 * this composer and never invalidate `renderAfterLine` or sibling diff lines.
 */
function ActiveReviewCommentComposer(props: Readonly<{
    initialBody: string;
    filePath: string;
    source: ReviewCommentSource;
    lines: readonly CodeLine[];
    targetLine: CodeLine;
    targetSide?: CodeLineCommentTarget['diffSide'];
    activeCommentRangeLines: readonly CodeLine[] | null;
    contextRadius: number;
    existing: ReviewCommentDraft | null;
    onClose: () => void;
    onUpsertDraft?: (draft: ReviewCommentDraft) => void | Promise<void>;
    onDeleteDraft?: (commentId: string) => void;
    onError?: (message: string) => void;
    savingRef: React.MutableRefObject<boolean>;
    gutterCloseRef: React.Ref<() => void>;
}>) {
    const {
        initialBody,
        filePath,
        source,
        lines,
        targetLine,
        targetSide,
        activeCommentRangeLines,
        contextRadius,
        existing,
        onClose,
        onUpsertDraft,
        onDeleteDraft,
        onError,
        savingRef,
    } = props;
    const [commentBody, setCommentBody] = React.useState(initialBody);
    const [saving, setSaving] = React.useState(false);
    const attemptedDraft = React.useRef<ReviewCommentDraft | null>(null);
    const mountedRef = React.useRef(true);
    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            savingRef.current = false;
        };
    }, [savingRef]);

    const handleSave = React.useCallback(() => {
        if (savingRef.current) return;
        const body = commentBody.trim();
        if (!body) {
            onError?.(t('files.reviewComments.errors.empty'));
            return;
        }

        let draft = attemptedDraft.current;
        if (draft?.body !== body) {
            if (existing) {
                draft = { ...existing, body };
            } else if (activeCommentRangeLines && activeCommentRangeLines.length > 1) {
                draft = buildReviewCommentDraftFromCodeLineRange({
                    filePath,
                    source,
                    lines,
                    rangeLines: activeCommentRangeLines,
                    side: targetSide,
                    body,
                    contextRadius,
                });
            } else {
                draft = buildReviewCommentDraftFromCodeLine({
                    filePath,
                    source,
                    lines,
                    targetLine,
                    side: targetSide,
                    body,
                    contextRadius,
                });
            }
        }
        attemptedDraft.current = draft;
        const fail = (error: unknown) => {
            savingRef.current = false;
            if (mountedRef.current) setSaving(false);
            onError?.(error instanceof Error ? error.message : t('common.error'));
        };
        try {
            const write = onUpsertDraft?.(draft);
            if (write) {
                savingRef.current = true;
                setSaving(true);
                void write.then(() => {
                    savingRef.current = false;
                    if (mountedRef.current) setSaving(false);
                    onClose();
                }, fail);
            } else {
                onClose();
            }
        } catch (error) {
            fail(error);
        }
    }, [
        activeCommentRangeLines,
        commentBody,
        contextRadius,
        existing,
        filePath,
        lines,
        onClose,
        onError,
        onUpsertDraft,
        savingRef,
        source,
        targetLine,
        targetSide,
    ]);

    React.useImperativeHandle(props.gutterCloseRef, () => () => {
        if (commentBody.trim() && commentBody.trim() !== initialBody.trim()) {
            if (onUpsertDraft) handleSave();
            return;
        }
        onClose();
    }, [commentBody, handleSave, initialBody, onClose, onUpsertDraft]);

    const handleDelete = React.useMemo(() => existing ? () => {
        onDeleteDraft?.(existing.id);
        onClose();
    } : undefined, [existing, onClose, onDeleteDraft]);

    return (
        <ReviewCommentInlineComposer
            value={commentBody}
            onChange={setCommentBody}
            saving={saving}
            onCancel={onClose}
            onDelete={handleDelete}
            onSave={handleSave}
        />
    );
}

export function useCodeLinesReviewComments(params: {
    enabled: boolean;
    filePath: string;
    source: ReviewCommentSource;
    lines: readonly CodeLine[];
    drafts: readonly ReviewCommentDraft[];
    contextRadius?: number;
    onUpsertDraft?: (draft: ReviewCommentDraft) => void | Promise<void>;
    onDeleteDraft?: (commentId: string) => void;
    onError?: (message: string) => void;
}): {
    onPressAddComment: (line: CodeLineCommentTarget) => void;
    onPressAddCommentRange: (rangeLines: readonly CodeLine[], side?: CodeLineCommentTarget['diffSide']) => void;
    renderAfterLine: (line: CodeLine) => React.ReactNode;
    isCommentActive: (line: CodeLine, side?: CodeLineCommentTarget['diffSide']) => boolean;
} | null {
    const enabled = params.enabled;
    const filePath = params.filePath;
    const source = params.source;
    const lines = params.lines;
    const drafts = params.drafts;
    const contextRadius = params.contextRadius ?? 2;
    const onUpsertDraft = params.onUpsertDraft;
    const onDeleteDraft = params.onDeleteDraft;
    const onError = params.onError;

    const [activeTarget, setActiveTarget] = React.useState<Pick<CodeLineCommentTarget, 'id' | 'diffSide'> | null>(null);
    const [activeCommentRangeLines, setActiveCommentRangeLines] = React.useState<readonly CodeLine[] | null>(null);
    const [activeEditingDraftId, setActiveEditingDraftId] = React.useState<string | null>(null);
    const [initialCommentBody, setInitialCommentBody] = React.useState('');
    const [composerSessionId, setComposerSessionId] = React.useState(0);
    const savingRef = React.useRef(false);
    const gutterCloseRef = React.useRef<(() => void) | null>(null);

    const closeComposer = React.useCallback(() => {
        setActiveTarget(null);
        setActiveCommentRangeLines(null);
        setActiveEditingDraftId(null);
        setInitialCommentBody('');
    }, []);

    const draftsByLineId = React.useMemo(() => buildDraftsByResolvedLineId({
        filePath,
        source,
        lines,
        drafts,
    }), [drafts, filePath, lines, source]);

    const isCommentActive = React.useCallback((line: CodeLine, side?: CodeLineCommentTarget['diffSide']): boolean => {
        if (!enabled) return false;
        if (line.renderIsHeaderLine) return false;
        if (!activeTarget || (side && side !== activeTarget.diffSide)) return false;
        return activeTarget.id === line.id || activeCommentRangeLines?.some((rangeLine) => rangeLine.id === line.id) === true;
    }, [activeTarget, activeCommentRangeLines, enabled]);

    const onPressAddComment = React.useCallback((line: CodeLineCommentTarget) => {
        if (!enabled || savingRef.current) return;
        if (line.renderIsHeaderLine) return;

        if (isCommentActive(line, line.diffSide)) {
            (gutterCloseRef.current ?? closeComposer)();
            return;
        }
        const existingDraft = (draftsByLineId.get(line.id) ?? [])[0] ?? null;
        const lineSide = line.diffSide ?? (source === 'diff' ? (line.kind === 'remove' ? 'before' : 'after') : undefined);
        setActiveTarget({ id: line.id, diffSide: lineSide });
        setActiveCommentRangeLines(null);
        setActiveEditingDraftId(existingDraft?.id ?? null);
        setInitialCommentBody(existingDraft?.body ?? '');
        setComposerSessionId((prev) => prev + 1);
    }, [closeComposer, draftsByLineId, enabled, isCommentActive, source]);

    const onPressAddCommentRange = React.useCallback((rangeLines: readonly CodeLine[], side?: CodeLineCommentTarget['diffSide']) => {
        if (!enabled || savingRef.current) return;
        const filtered = rangeLines.filter((line) => !line.renderIsHeaderLine);
        const inferredSide = resolveReviewCommentRangeSide(source, filtered);
        if (inferredSide === null) {
            onError?.(t('files.selectionFailed'));
            return;
        }
        const endLine = filtered[filtered.length - 1];
        if (!endLine) return;

        const existingDraft = (draftsByLineId.get(endLine.id) ?? [])[0] ?? null;
        setActiveTarget({ id: endLine.id, diffSide: side ?? inferredSide });
        setActiveCommentRangeLines(filtered);
        setActiveEditingDraftId(existingDraft?.id ?? null);
        setInitialCommentBody(existingDraft?.body ?? '');
        setComposerSessionId((prev) => prev + 1);
    }, [draftsByLineId, enabled, onError, source]);

    const startEditingDraft = React.useCallback((line: CodeLine, draft: ReviewCommentDraft) => {
        if (!enabled || savingRef.current) return;
        if (line.renderIsHeaderLine) return;
        setActiveTarget({ id: line.id, diffSide: 'side' in draft.anchor ? draft.anchor.side : undefined });
        setActiveCommentRangeLines(null);
        setActiveEditingDraftId(draft.id);
        setInitialCommentBody(draft.body);
        setComposerSessionId((prev) => prev + 1);
    }, [enabled]);

    const renderAfterLine = React.useCallback((line: CodeLine) => {
        if (!enabled) return null;
        if (line.renderIsHeaderLine) return null;

        const drafts = draftsByLineId.get(line.id) ?? [];

        const isActive = activeTarget?.id === line.id;
        if (!isActive && drafts.length === 0) return null;

        const existing = activeEditingDraftId
            ? drafts.find((d) => d.id === activeEditingDraftId) ?? null
            : null;

        // One placement for both states, so saving a comment swaps the card in place.
        return (
            <View style={reviewCommentSlot.slot}>
                {drafts.length > 0 && !isActive ? (
                    <ReviewCommentSavedDrafts
                        drafts={drafts}
                        onEditDraft={(draft) => startEditingDraft(line, draft)}
                        onDeleteDraft={onDeleteDraft}
                        onUpdateDraft={onUpsertDraft}
                        style={{ gap: 6 }}
                        testID={`review-comment-saved-drafts:${line.id}`}
                    />
                ) : null}

                {isActive ? (
                    <ActiveReviewCommentComposer
                        key={`${line.id}:${activeEditingDraftId ?? 'new'}:${composerSessionId}`}
                        initialBody={initialCommentBody}
                        filePath={filePath}
                        source={source}
                        lines={lines}
                        targetLine={line}
                        targetSide={activeTarget?.diffSide}
                        activeCommentRangeLines={activeCommentRangeLines}
                        contextRadius={contextRadius}
                        existing={existing}
                        onClose={closeComposer}
                        onUpsertDraft={onUpsertDraft}
                        onDeleteDraft={onDeleteDraft}
                        onError={onError}
                        savingRef={savingRef}
                        gutterCloseRef={gutterCloseRef}
                    />
                ) : null}
            </View>
        );
    }, [
        activeTarget,
        activeCommentRangeLines,
        activeEditingDraftId,
        closeComposer,
        composerSessionId,
        contextRadius,
        draftsByLineId,
        enabled,
        filePath,
        initialCommentBody,
        lines,
        onDeleteDraft,
        onError,
        onUpsertDraft,
        source,
        startEditingDraft,
    ]);

    if (!enabled) return null;
    return { onPressAddComment, onPressAddCommentRange, renderAfterLine, isCommentActive };
}
