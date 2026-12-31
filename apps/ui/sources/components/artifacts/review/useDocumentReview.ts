import * as React from 'react';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import type { ReviewListRequestV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';

import type { ReviewedEdition } from '@/components/reviews/edition/ReviewedEditionLine';
import { humanPrincipals, projectPeople } from '@/components/reviews/detail/ReviewDetailHost';
import { reviewRosterOf, reviewRoundReviewerIdentity } from '@/components/reviews/reviewRoundReviewers';
import { useReviewNewRound } from '@/components/reviews/detail/useReviewNewRound';
import type { ReviewNewRoundReviewer } from '@/components/reviews/detail/ReviewNewRoundDialog';
import { useReviewDetail } from '@/components/reviews/useReviewDetail';
import { useReviewList } from '@/components/reviews/useReviewList';
import { readReviewFindingDecision } from '@/components/sessions/reviews/findings/reviewFindingComment';
import { useReviewComments } from '@/components/sessions/reviews/findings/useReviewRunComments';
import { useSharePrincipalNames } from '@/components/sharing/sharePrincipalNames';
import { Modal } from '@/modal';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { readReviewList, type DocumentReviewListReadResult } from '@/sync/api/reviews/list';
import { readOwnReviewFindingDecisionUndo } from '@/sync/domains/reviews/comments/reviewRunComments';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
import { serverAccountScopedResourceKey, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { documentFindingVersion } from './documentFindings';
import type { DocumentReviewFindings } from './useDocumentReviewMargin';

type Round = ReviewArtifactV1['rounds'][number];
type Reading = Readonly<{ reviewId: string; round: Round; rounds: readonly Round[] }>;

const DOCUMENT_REVIEWS: ReviewListRequestV1 = { subjectKind: 'document', limit: 1 };
const NOTHING: readonly ReviewCommentV1[] = [];
const NO_PEOPLE: readonly ReviewNewRoundReviewer[] = [];
const saves = (saved: Promise<boolean>, lifetime: ServerAccountScopeLifetime | null) => fireAndForget(saved.then(ok => {
    if (!ok && lifetime?.isCurrent()) Modal.alert(t('common.error'), t('runPage.review.couldNotSaveChoice'));
}, error => {
    if (!lifetime?.isCurrent()) return;
    const fallbackMessage = t('runPage.review.couldNotSaveChoice');
    const failure = readActionFailureEnvelope(error) ?? readActionFailureEnvelope(error instanceof Error ? error.cause : null);
    if (failure) alertActionExecutionFailure(failure, { fallbackMessage });
    else Modal.alert(t('common.error'), fallbackMessage);
}), { tag: 'documentReview.decide' });
const ended = (round: Round) => round.state === 'completed' || round.state === 'partial';

/**
 * What stands beside a version: its own latest reading, else the last finished one of an earlier version. A reading that
 * broke off says nothing about a later version, and a later version's reading says nothing about an earlier one.
 */
export function readingBeside(readings: readonly Reading[], shownVersion: number): Reading | null {
    let own: Reading | null = null;
    let before: Reading | null = null;
    for (const reading of readings) {
        const version = reading.round.subject!.bodyVersion;
        const later = (than: Reading | null) => than === null || reading.round.startedAt > than.round.startedAt;
        if (version === shownVersion) { if (later(own)) own = reading; }
        else if (version < shownVersion && ended(reading.round)) {
            const best = before?.round.subject!.bodyVersion ?? 0;
            if (version > best || (version === best && later(before))) before = reading;
        }
    }
    return own ?? before;
}

/**
 * Every reading of one Document. The Home can't tell which Document a Review is about, so its Reviews are opened here;
 * the observed list says whether there are any, and settles anew each time one of them changed.
 */
function useDocumentReadings(artifactId: string, scope: ServerAccountScope | null, enabled: boolean) {
    const { items, status, error, refresh } = useReviewList(DOCUMENT_REVIEWS, { scope, enabled });
    const key = enabled && scope ? serverAccountScopedResourceKey(scope, artifactId) : null;
    const [read, setRead] = React.useState<Readonly<{ key: string; result: DocumentReviewListReadResult }> | null>(null);
    const none = items?.length === 0;
    const settled = status === 'ready' && !none;
    React.useEffect(() => {
        if (!scope || !key || !settled) return;
        const controller = new AbortController();
        fireAndForget(readReviewList(scope, { documentArtifactId: artifactId }, controller.signal).then(result => {
            // A failed refresh keeps what was read before it.
            if (!controller.signal.aborted) setRead(before => result.kind === 'failed' && !isAuthoritativeScopedSnapshotRefusalKind(result.failure.kind)
                && before?.key === key && before.result.kind === 'completed'
                ? before : { key, result });
        }), { tag: 'documentReview.readings' });
        return () => controller.abort();
    }, [artifactId, key, scope, settled]);
    const withdrawn = error && isAuthoritativeScopedSnapshotRefusalKind(error.kind);
    const result = key && read?.key === key && !none && !withdrawn ? read.result : null;
    const known = result?.kind === 'completed' ? result.value : null;
    const readings = React.useMemo((): readonly Reading[] => {
        if (!known) return [];
        const roundsByReview = new Map<string, Round[]>();
        for (const { reviewId, round } of known.rounds) {
            const rounds = roundsByReview.get(reviewId);
            if (rounds) rounds.push(round);
            else roundsByReview.set(reviewId, [round]);
        }
        return known.rounds.map(({ reviewId, round }) => ({ reviewId, round, rounds: roundsByReview.get(reviewId)! }));
    }, [known]);
    // Whether anybody read it is unknown when the list itself didn't answer: the page says no more than that.
    const unanswered = items === null && error !== null;
    const failure = !known && !none && result?.kind === 'failed' ? result.failure : null;
    return { readings, failure, refresh, settling: enabled && !none && !known && !failure && !unanswered, unsure: unanswered || (known !== null && !known.complete) };
}

/** Who read which version of one saved Document, what they found, and what this person can do about it. */
export function useDocumentReview(input: Readonly<{
    artifactId: string;
    shownVersion: number | undefined;
    scope: ServerAccountScope | null;
    enabled: boolean;
}>) {
    const { artifactId, shownVersion, scope } = input;
    const enabled = input.enabled && scope !== null && shownVersion !== undefined;
    const list = useDocumentReadings(artifactId, scope, enabled);
    const { readings } = list;
    const candidate = React.useMemo(() => enabled ? readingBeside(readings, shownVersion) : null, [enabled, readings, shownVersion]);
    const detail = useReviewDetail(candidate?.reviewId ?? '', { scope, enabled: candidate !== null, includeRecord: true });
    const reading = detail.error && (detail.error.code === 'review_not_found' || isAuthoritativeScopedSnapshotRefusalKind(detail.error.kind))
        ? null : candidate;
    const reviewId = reading?.reviewId ?? null;
    const comments = useReviewComments({ scope, reviewId, enabled: reviewId !== null, loadAll: true });
    const admitted = reading ? detail.data : null;
    const record = admitted?.record ?? null;
    const human = admitted?.human ?? null;
    const artifact = admitted?.artifact ?? null;
    const canEdit = artifact !== null && readArtifactAccessCapabilities(artifact).canEdit;

    const accountId = scope?.accountId ?? null;
    const principals = React.useMemo(() => humanPrincipals(human, null, accountId), [accountId, human]);
    const { names } = useSharePrincipalNames(principals.length > 0 ? principals : null, scope?.serverId ?? null);
    const lastRound = record?.rounds.at(-1)?.ordinal;
    // The same people are asked again, as on the Review's own page.
    const people = React.useMemo(() => {
        if (!canEdit || !human || lastRound === undefined) return NO_PEOPLE;
        return projectPeople({ human, round: lastRound, names, viewerAccountId: accountId })?.participants.flatMap(person => {
            const request = human.requests.find(item => item.id === person.id);
            return request ? [{ id: person.id, label: person.label, mark: person.mark, continuity: 'asked_again' as const, required: request.required }] : [];
        }) ?? NO_PEOPLE;
    }, [accountId, canEdit, human, lastRound, names]);
    const subject = React.useMemo(() => shownVersion === undefined ? undefined
        : { kind: 'document' as const, artifactId, bodyVersion: shownVersion }, [artifactId, shownVersion]);
    const newRound = useReviewNewRound({ scope, record, canEdit, people, subject });

    const roster = React.useMemo(() => reading ? reviewRosterOf(reading.rounds) : undefined, [reading]);
    const readBy = React.useCallback((round: Round, reviewerId: string) => {
        const { name, agentId } = reviewRoundReviewerIdentity(round, reviewerId, roster);
        return { name, agentId };
    }, [roster]);
    const loaded = comments.status === 'loaded' && comments.cursor === null;
    const { decide, undoDecision, pending } = comments;
    const readVersion = reading?.round.subject!.bodyVersion;
    const rounds = reading?.rounds;
    const versionOf = React.useCallback((comment: ReviewCommentV1) => rounds && documentFindingVersion(comment, artifactId, rounds), [artifactId, rounds]);
    // One count here and on the Review's own page: a finding about the whole Document is one of them.
    const found = React.useMemo(() => readVersion === undefined ? NOTHING : comments.comments.filter(comment => versionOf(comment) === readVersion),
        [comments.comments, readVersion, versionOf]);
    /** What of it the person hasn't left as it is, in the order of the text; what is about all of it comes last. */
    const open = React.useMemo(() => found.filter(comment =>
        readReviewFindingDecision(comment.reviewTriageStatus, comment.state, pending[comment.id]) !== 'reject')
        .sort((left, right) => (left.anchor.kind === 'doc_passage' ? left.anchor.passage.range.start : Number.MAX_SAFE_INTEGER)
            - (right.anchor.kind === 'doc_passage' ? right.anchor.passage.range.start : Number.MAX_SAFE_INTEGER)), [found, pending]);
    const edition = React.useMemo((): ReviewedEdition | null => reading === null ? null : {
        version: reading.round.subject!.bodyVersion, state: reading.round.state, at: reading.round.finishedAt ?? reading.round.startedAt,
        readers: reading.round.reviewerIds.map(id => readBy(reading.round, id)),
        findings: loaded ? found.length : null, open: loaded ? open.length : null }, [found.length, loaded, open.length, readBy, reading]);

    const { lifetime } = detail;
    const findings = React.useMemo((): DocumentReviewFindings | null => {
        if (!reading || comments.comments.length === 0) return null;
        return {
            comments: comments.comments,
            versionOf,
            readerOf: (comment) => {
                const seen = comment.appearances?.[0];
                const round = reading.rounds.find(item => item.ordinal === (seen?.roundOrdinal ?? comment.roundOrdinal)) ?? reading.round;
                return readBy(round, seen?.reviewerId ?? round.reviewerIds[0] ?? '');
            },
            pending,
            shownRead: readVersion === shownVersion && ended(reading.round),
            onLeave: canEdit ? (comment) => { saves(decide(comment.id, 'reject'), lifetime); } : null,
            onUndo: canEdit && accountId ? (comment) => {
                const undo = readOwnReviewFindingDecisionUndo(comment, accountId);
                return undo ? () => { saves(undoDecision(comment.id, undo.serverRevision), lifetime); } : null;
            } : null,
        };
    }, [accountId, canEdit, comments.comments, decide, lifetime, pending, readBy, readVersion, reading, shownVersion, undoDecision, versionOf]);
    return {
        /** Who read this Document isn't known yet. */
        settling: list.settling,
        /** Some Review couldn't be opened here, so it isn't certain that nobody read it. */
        unsure: list.unsure,
        failure: list.failure ?? (candidate ? detail.error : null),
        retry: async () => { await Promise.all([list.refresh(), detail.refresh(), comments.refresh()]); },
        reviewId, roundOrdinal: reading?.round.ordinal, edition, findings, newRound,
        wanted: readVersion === shownVersion ? open : NOTHING,
        /** The round that reads right now, for its Stop. */
        running: canEdit && reviewId && reading?.round.state === 'running'
            ? { reviewId, round: reading.round, workflowRunId: detail.data?.review.workflowRunId, sourceServerId: artifact?.sourceServerId } : null,
    };
}

export type DocumentReview = ReturnType<typeof useDocumentReview>;
