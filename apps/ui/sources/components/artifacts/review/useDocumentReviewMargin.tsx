import * as React from 'react';
import type { DocPassageRefV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationV1';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewTriageStatus } from '@happier-dev/protocol/reviews/reviewTriageStatus';

import { readReviewFindingDecision } from '@/components/sessions/reviews/findings/reviewFindingComment';

import type { ArtifactPassageMargin } from '../ArtifactPassageSelection';
import { DocumentFindingCard } from './DocumentFindingCard';
import { mergeDocumentFindingPassages, placeDocumentFindings, readDocumentFindingPassageId } from './documentFindings';

/** What readers found in the Document, and how this person answers it. */
export type DocumentReviewFindings = Readonly<{
    comments: readonly ReviewCommentV1[];
    /** The version of this Document a comment is about, when it is a finding about it. */
    versionOf: (comment: ReviewCommentV1) => number | undefined;
    reported: ReadonlySet<string>;
    readerOf: (comment: ReviewCommentV1) => Readonly<{ name: string; agentId: string | null }>;
    /** Somebody has read the version on screen to its end. */
    shownRead: boolean;
    /** Answers on their way to the Home. */
    pending: Readonly<Record<string, ReviewTriageStatus>>;
    /** `null` when this person can't decide here. */
    onLeave: ((comment: ReviewCommentV1) => void) | null;
    onUndo: ((comment: ReviewCommentV1) => (() => void) | null) | null;
}>;

const NO_PASSAGES: ArtifactPassageMargin['passages'] = Object.freeze([]);

/**
 * A Document's margin with its readers' findings among its comment threads. Without findings the threads' own margin comes
 * back untouched; an earlier version has no threads, and then the findings alone make the margin.
 */
export function useDocumentReviewMargin(input: Readonly<{
    threads: ArtifactPassageMargin | undefined;
    findings: DocumentReviewFindings | null;
    source: string | null;
    revision: DocPassageRefV1['revision'] | null;
    onOpenVersion: (version: number) => void;
}>): ArtifactPassageMargin | undefined {
    const { threads, findings, source, onOpenVersion } = input;
    const headerVersion = input.revision?.headerVersion;
    const bodyVersion = input.revision?.bodyVersion;
    const [focusedFinding, setFocusedFinding] = React.useState<string | null>(null);
    const comments = findings?.comments;
    const versionOf = findings?.versionOf;
    const placed = React.useMemo(() => comments && versionOf && source !== null && headerVersion !== undefined && bodyVersion !== undefined
        ? placeDocumentFindings({ comments, versionOf, source, revision: { headerVersion, bodyVersion } }) : [],
    [bodyVersion, comments, headerVersion, source, versionOf]);
    const byId = React.useMemo(() => new Map(placed.map(finding => [finding.comment.id, finding])), [placed]);
    const pending = findings?.pending;
    const passages = React.useMemo(() => mergeDocumentFindingPassages(threads?.passages ?? NO_PASSAGES, placed, finding =>
        readReviewFindingDecision(finding.comment.reviewTriageStatus, finding.comment.state, pending?.[finding.comment.id]) === 'reject'),
    [pending, placed, threads?.passages]);
    return React.useMemo(() => {
        if (!findings || bodyVersion === undefined || placed.length === 0) return threads;
        const focus = (id: string) => {
            const finding = readDocumentFindingPassageId(id);
            setFocusedFinding(finding);
            // One thing in the margin is in focus: a thread gives way to the finding, and the other way round.
            if (finding === null) threads?.onFocus(id);
        };
        return {
            ...threads,
            // Findings hang in the text; only threads need a column beside it.
            column: threads !== undefined,
            passages,
            focusedId: focusedFinding !== null ? passages.find(({ id }) => readDocumentFindingPassageId(id) === focusedFinding)?.id ?? null : threads?.focusedId ?? null,
            onFocus: focus,
            onOpen: id => readDocumentFindingPassageId(id) === null ? threads?.onOpen(id) : focus(id),
            renderCard: (id) => {
                const commentId = readDocumentFindingPassageId(id);
                if (commentId === null) return threads?.renderCard(id) ?? null;
                const finding = byId.get(commentId);
                if (!finding) return null;
                const { comment } = finding;
                return <DocumentFindingCard finding={finding} shownVersion={bodyVersion} reader={findings.readerOf(comment)}
                    shownRead={findings.shownRead} reportedInShownEdition={findings.reported.has(commentId)}
                    left={readReviewFindingDecision(comment.reviewTriageStatus, comment.state, findings.pending[comment.id]) === 'reject'}
                    focused={focusedFinding === commentId}
                    onFocus={() => setFocusedFinding(current => current === commentId ? null : commentId)}
                    onLeave={findings.onLeave ? () => findings.onLeave?.(comment) : null}
                    onUndo={findings.onUndo?.(comment) ?? null}
                    onOpenVersion={onOpenVersion} />;
            },
        };
    }, [bodyVersion, byId, findings, focusedFinding, onOpenVersion, passages, placed.length, threads]);
}
