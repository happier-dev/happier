import { locateDocPassageV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import type { DocPassageRefV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationV1';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewTriageStatus } from '@happier-dev/protocol/reviews/reviewTriageStatus';

import { isOpenReviewFinding, projectReviewFindingRoots, readReviewFindingStanding } from '../../reviews/finding/reviewFindingRoots';

import type { ArtifactMarginPassage } from '../ArtifactPassageSelection';
import type { DocPassageMarginLocation } from '../docPassageMargin';

/** A finding about the Document, placed in the version on screen. */
export type DocumentFinding = Readonly<{
    comment: ReviewCommentV1;
    /** The version its reader had. */
    version: number;
    /** `null`: it is about the whole Document, so it has no place in the text and follows it. */
    passage: DocPassageRefV1 | null;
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

/** The version of this Document a finding is about: its sentence names it, else the round that first said it. */
export function documentFindingVersion(comment: ReviewCommentV1, artifactId: string, rounds: Readonly<ReviewArtifactV1['rounds']>): number | undefined {
    if (!comment.finding) return undefined;
    const { anchor } = comment;
    if (anchor.kind === 'doc_passage') return anchor.passage.ref.artifactId === artifactId ? anchor.passage.revision.bodyVersion : undefined;
    if (anchor.kind !== 'finding') return undefined;
    const ordinal = comment.appearances?.[0]?.roundOrdinal ?? comment.roundOrdinal;
    const subject = rounds.find(round => round.ordinal === ordinal)?.subject;
    return subject?.artifactId === artifactId ? subject.bodyVersion : undefined;
}

type Round = ReviewArtifactV1['rounds'][number];

export function projectDocumentReviewFindings(comments: readonly ReviewCommentV1[],
    reading: Readonly<{ reviewId: string; round: Round; rounds: readonly Round[] }>,
    pending: Readonly<Record<string, ReviewTriageStatus>>) {
    const { reviewId, round, rounds } = reading;
    const context = { ...round, reviewId, roundOrdinal: round.ordinal };
    const subject = round.subject!;
    const ordinals = new Set(rounds.filter(candidate => candidate.ordinal <= round.ordinal
        && candidate.subject?.bodyVersion === subject.bodyVersion).map(candidate => candidate.ordinal));
    const { roots } = projectReviewFindingRoots(reviewId, comments, round.ordinal);
    const reported = new Set<string>();
    const stillOpen: ReviewCommentV1[] = [];
    /** Those the round itself still reports. */
    let openHere = 0;
    for (const comment of roots) {
        if (comment.tombstone || comment.flags.redacted || !comment.finding) continue;
        const ofThisVersion = comment.appearances?.some(appearance => ordinals.has(appearance.roundOrdinal))
            || documentFindingVersion(comment, subject.artifactId, rounds) === subject.bodyVersion;
        if (ofThisVersion) reported.add(comment.id);
        const standing = readReviewFindingStanding(comment, context, rounds, pending[comment.id]);
        const open = isOpenReviewFinding(standing);
        if (open) openHere += 1;
        // The same words can't have put it right: a later reading that doesn't repeat a finding leaves it open.
        if (open || (ofThisVersion && isOpenReviewFinding({ ...standing, appearance: null }))) stillOpen.push(comment);
    }
    return { reported, openHere, stillOpen };
}

export function placeDocumentFindings(input: Readonly<{
    comments: readonly ReviewCommentV1[];
    versionOf: (comment: ReviewCommentV1) => number | undefined;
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
        const version = input.versionOf(comment);
        // What was said about a later version isn't about this one.
        if (version === undefined || version > shown) return [];
        const passage = comment.anchor.kind === 'doc_passage' ? comment.anchor.passage : null;
        return [{ comment, version, passage, location: passage ? locate(passage) : { state: 'detached' as const } }];
    });
    // A changed or gone sentence is told against the version read just before this one, not against every older one.
    const before = Math.max(0, ...placed.map(({ version }) => version).filter(version => version < shown));
    return placed.filter(({ version, location }) => version >= before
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
