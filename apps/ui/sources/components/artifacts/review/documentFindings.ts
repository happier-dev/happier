import { locateDocPassageV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import type { DocPassageRefV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationV1';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';

import type { ArtifactMarginPassage } from '../ArtifactPassageSelection';
import type { DocPassageMarginLocation } from '../docPassageMargin';

/** A finding about words of the Document, placed in the version on screen. */
export type DocumentFinding = Readonly<{
    comment: ReviewCommentV1;
    passage: DocPassageRefV1;
    location: DocPassageMarginLocation;
}>;

const PREFIX = 'review-finding:';

/** Findings stand among the Doc's comment threads, so their place in the margin carries its own name. */
export function documentFindingPassageId(commentId: string): string {
    return `${PREFIX}${commentId}`;
}

export function readDocumentFindingPassageId(id: string): string | null {
    return id.startsWith(PREFIX) ? id.slice(PREFIX.length) : null;
}

export function placeDocumentFindings(input: Readonly<{
    comments: readonly ReviewCommentV1[];
    artifactId: string;
    source: string;
    revision: DocPassageRefV1['revision'];
}>): readonly DocumentFinding[] {
    const locate = (target: DocPassageRefV1): DocPassageMarginLocation => {
        const { source, revision } = input;
        const placed = locateDocPassageV1({ target, source, revision });
        if (placed.state === 'exact' || placed.state === 'relocated' || target.revision.bodyVersion === revision.bodyVersion) return placed;
        // The words beside it may have been rewritten; a sentence that still stands exactly once is neither changed nor gone.
        const unchanged = locateDocPassageV1({ target: { ...target, prefix: undefined, suffix: undefined }, source, revision });
        return unchanged.state === 'detached' ? placed : unchanged;
    };
    const shown = input.revision.bodyVersion;
    const placed = input.comments.flatMap((comment) => {
        const { anchor } = comment;
        // What was said about a later version isn't about this one.
        if (!comment.finding || anchor.kind !== 'doc_passage' || anchor.passage.ref.artifactId !== input.artifactId
            || anchor.passage.revision.bodyVersion > shown) return [];
        return [{ comment, passage: anchor.passage, location: locate(anchor.passage) }];
    });
    // A changed or gone sentence is told against the version read just before this one, not against every older one.
    const before = Math.max(0, ...placed.map(({ passage }) => passage.revision.bodyVersion).filter(version => version < shown));
    return placed.filter(({ passage, location }) => passage.revision.bodyVersion >= before
        || (location.state !== 'revised' && location.state !== 'detached'));
}

/** Comment threads and findings in reading order; whatever has no place any more follows the placed ones. */
export function mergeDocumentFindingPassages(threads: readonly ArtifactMarginPassage[], findings: readonly DocumentFinding[],
    decided: (finding: DocumentFinding) => boolean): readonly ArtifactMarginPassage[] {
    if (findings.length === 0) return threads;
    const start = (passage: ArtifactMarginPassage) => passage.location.state === 'detached' ? Number.MAX_SAFE_INTEGER : passage.location.range.start;
    return [...threads, ...findings.map((finding): ArtifactMarginPassage => ({
        id: documentFindingPassageId(finding.comment.id), location: finding.location,
        mark: decided(finding) ? 'settled' : 'finding', inline: true,
    }))].sort((left, right) => start(left) - start(right));
}
