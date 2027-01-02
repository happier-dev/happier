import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Dimensions } from 'react-native';
import { ARTIFACT_REVISION_ACCEPTANCE_ACCEPT_V1, type ArtifactRevisionAcceptanceV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { captureDocPassageV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { openStoredReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/content';
import { deriveReviewCommentStructuralMutationV1, ReviewCommentCommitMutationRequestV1Schema, ReviewCommentPrepareMutationRequestV1Schema,
    ReviewCommentPrepareMutationResponseV1Schema, type ReviewCommentPrepareMutationResponseV1 } from '@happier-dev/protocol/reviews/comments/mutation';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { computeReviewContentArtifactTagV1, REVIEW_GET_CONTENT_ARTIFACT_QUERY_V1,
    REVIEW_GET_KNOWN_CONTENT_ARTIFACT_TAG_QUERY_V1, REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1,
    ReviewGetHttpBodyV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';

import { standardCleanup } from '@/dev/testkit';
import { DestinationInstanceContext, type DestinationNavigation } from '@/components/appShell/workspace/destinationInstanceContext';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { ArtifactHeader } from '@/sync/domains/artifacts/artifactTypes';
import { reviewViewRoute } from '../artifactViewRoute';
import { t } from '@/text';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { Modal } from '@/modal';

let width = 1440;
installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
const { ArtifactView } = await import('../ArtifactView');
await import('@/components/reviews/finding/ReviewFindingBody');
const { useArtifact } = await import('@/sync/store/hooks');

/** The page as its route opens it: with the row the App holds. */
function LetterPage({ bodyVersion, reviewAddress }: Readonly<{ bodyVersion?: number; reviewAddress?: React.ComponentProps<typeof ArtifactView>['reviewAddress'] }>) {
    return <ArtifactView artifactId="letter" artifact={useArtifact('letter')} presentation="page" bodyVersion={bodyVersion} reviewAddress={reviewAddress} />;
}

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
beforeEach(() => {
    vi.spyOn(Dimensions, 'get').mockImplementation(() => ({ width, height: 900, scale: 1, fontScale: 1 }));
});
afterEach(async () => {
    standardCleanup();
    await fixture?.dispose();
    fixture = undefined;
    vi.mocked(Dimensions.get).mockRestore();
    width = 1440;
});

const READ = 'Dear hosts,\n\nNothing is lost. We will move everything over for you soon.\n\nYour old login keeps working.\n\nJust write to us.';
const NEWEST = 'Dear hosts,\n\nNothing is lost. We move your bookings on the night of 14 March.\n\nYour old login keeps working.';

const EARLIER_RETURN = { v: 1, at: 2, by: { kind: 'session', id: 'removed-session' }, bodyVersion: 2 } as const;

function letterRound(ordinal: number, version: number, name: string, startedAt: number) {
    return { ordinal, state: 'completed', startedAt, finishedAt: startedAt + 1, reviewerIds: ['reviewer-1'], runs: [],
        reviewerDisplayNames: { 'reviewer-1': name }, subject: { kind: 'document', artifactId: 'letter', bodyVersion: version } };
}

/** A Home with a letter and a Review that read version 2. */
async function openLetter(input: Readonly<{ name: string; newest: 2 | 3; bodyVersion?: number; rounds?: readonly Record<string, unknown>[]; reportedAgain?: boolean;
    earlierReturn?: Readonly<{ onReviewBodyRead: (reviewId: string) => void }>;
    /** The rounds of another Review of the same letter. */ beside?: readonly Record<string, unknown>[];
    /** Another page over the same Home, and a finding somebody took on there. */
    page?: React.ReactElement; accepted?: string; leftByAnother?: boolean; shared?: boolean; /** Stored as a saved prompt: the words lie in an envelope. */ prompt?: boolean; /** One more finding, about no single sentence. */ whole?: boolean; /** Its newest version waits to be accepted. */ onAccept?: (path: string) => void; /** Version 2 was accepted before anything was opened here. */ acceptedBefore?: boolean; reviewMissing?: boolean; offlineDecision?: boolean; loseDecisionReply?: boolean; onCommit?: (comment: ReviewCommentV1) => void }>) {
    const serverUrl = `https://${input.name}.test`;
    const passage = (quote: string) => {
        const start = READ.indexOf(quote);
        return captureDocPassageV1({ ref: { kind: 'doc', artifactId: 'letter', serverId: 'home' }, revision: { headerVersion: 1, bodyVersion: 2 },
            source: READ, range: { start, end: start + quote.length } });
    };
    const finding = (id: string, quote: string, title: string): ReviewCommentV1 => buildReviewCommentFixture({ id, threadId: id, reviewId: 'check', accountId: 'alice',
        roundOrdinal: 1, findingIdentity: id.padEnd(64, '0'), appearances: [{ roundOrdinal: 1, runId: 'run-1', reviewerId: 'reviewer-1' }],
        anchor: { kind: 'doc_passage', passage: passage(quote) }, finding: { id, title, summary: `${title} Explained.`, severity: 'high', category: 'docs' } });
    let comments = [finding('aa', 'We will move everything over for you soon.', 'Say when.'),
        finding('bb', 'Your old login keeps working.', 'Until when?'), finding('cc', 'Just write to us.', 'No address.')]
        .map((comment): ReviewCommentV1 => comment.id === input.accepted ? { ...comment, reviewTriageStatus: 'accept' }
            : comment.id === 'aa' && input.leftByAnother ? {
                ...comment, state: 'dismissed', reviewTriageStatus: 'reject', serverRevision: 2,
                transitions: [{ transitionId: 'other-leave', fromState: 'open', toState: 'dismissed', transitionedAt: 2,
                    transitionedBy: { kind: 'user', userId: 'another-account' }, reviewTriageStatus: 'reject' }],
            } : comment.id === 'bb' && input.reportedAgain ? {
                ...comment, appearances: [...comment.appearances!, { roundOrdinal: 2, runId: 'run-2', reviewerId: 'reviewer-1' }],
            } : comment);
    if (input.whole) comments.push({ ...finding('dd', 'Dear hosts,', 'It ends without a name.'), anchor: { kind: 'finding', runId: 'run-1', findingId: 'dd' } });
    const stored = (text: string) => input.prompt ? JSON.stringify({ v: 1, markdown: text, createdAtMs: 1, updatedAtMs: 1 }) : text;
    let acceptance: ArtifactRevisionAcceptanceV1 | null = input.acceptedBefore ? { acceptedBy: { bodyVersion: 2, displayName: null }, acceptedAt: 5 } : null;
    const saysAcceptance = (init?: RequestInit) => (input.onAccept || input.acceptedBefore) && new Headers(init?.headers).get('accept') === ARTIFACT_REVISION_ACCEPTANCE_ACCEPT_V1;
    let prepared: ReviewCommentPrepareMutationResponseV1 | undefined;
    const rounds = input.rounds ?? [letterRound(1, 2, 'Claude', 1)];
    const plain = (id: string, header: ArtifactHeader, body: string, bodyVersion: number) => createPlainArtifactHttpFixture({ id, title: 'x', isDecrypted: true,
        header, body, ownerAccountId: id === 'letter' && input.shared ? 'another-account' : 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion, seq: 1, createdAt: 1, updatedAt: 3 }, 'alice');
    const makeReview = (reviewId: string, reviewRounds: readonly Record<string, unknown>[]) => {
        const artifact = plain(reviewId, { kind: 'review.v1', v: 1, reviewId, title: 'Letter' }, JSON.stringify({ v: 1, rounds: reviewRounds }), 1);
        // Review reads carry the Artifact without the hints its own list adds.
        const contentArtifact = ArtifactHttpReadV1Schema.parse(projectArtifactBoundaryReadRow(artifact));
        const last = reviewRounds.at(-1) ?? { state: 'completed', ordinal: 1, finishedAt: 2 };
        const row = { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'document', sourceKind: 'direct', state: last.state,
            currentRoundOrdinal: last.ordinal, startedAt: 1, finishedAt: last.finishedAt, createdAt: 1, updatedAt: 2, counts: { total: 3, needsDecision: 3 } };
        const needsYou = { reviewId, roundOrdinal: last.ordinal, reason: 'review_needs_you', needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false };
        return { artifact, contentArtifact, last, row, needsYou };
    };
    const returnDetails = (bodyVersion: number) => input.earlierReturn ? { provenance: encodeArtifactRevisionDetailsFrameV1('plain',
        buildPlainArtifactRevisionFrameV1({ artifactId: 'letter', bodyVersion, provenance: { returned: EARLIER_RETURN } })) } : {};
    const review = makeReview('check', rounds);
    const reviews = input.earlierReturn
        ? [makeReview('another-check', [letterRound(1, 2, 'Sam', 3)]), review] : input.beside ? [makeReview('another-check', input.beside), review] : [review];
    fixture = await createSessionFilesViewFixture({ serverUrl, request: async (url, init) => {
        const { pathname: path, searchParams } = new URL(String(url));
        if (path === '/v1/reviews/list') {
            const includeEvidence = searchParams.get(REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1) === 'true';
            return Response.json({ cursor: null, items: rounds.length === 0 ? [] : reviews.map(({ row, needsYou, last, contentArtifact }) => {
                if (!includeEvidence) return { ...row, needsYou };
                input.earlierReturn?.onReviewBodyRead(row.reviewId);
                return { ...row, needsYou, roundEvidence: { contentArtifact,
                    rounds: [{ roundOrdinal: last.ordinal, requiredRepliesSettled: true, changesRequested: false, hasOpenFinding: true }] } };
            }) });
        }
        if (path === '/v1/reviews/get') {
            const request = ReviewGetHttpBodyV1Schema.parse(JSON.parse(String(init?.body)));
            const selected = reviews.find(({ row }) => row.reviewId === request.reviewId);
            if (input.reviewMissing || !selected) return Response.json({ error: 'review_not_found' }, { status: 404 });
            const { row, needsYou, last, contentArtifact } = selected;
            const includeContent = searchParams.get(REVIEW_GET_CONTENT_ARTIFACT_QUERY_V1) === 'true';
            const unchanged = includeContent && searchParams.get(REVIEW_GET_KNOWN_CONTENT_ARTIFACT_TAG_QUERY_V1)
                === computeReviewContentArtifactTagV1(contentArtifact);
            if (includeContent && !unchanged) input.earlierReturn?.onReviewBodyRead(row.reviewId);
            return Response.json({ review: row,
                ...(unchanged ? { contentArtifactUnchanged: true } : includeContent ? { contentArtifact } : {}),
                human: { reviewId: row.reviewId, roundOrdinal: last.ordinal, requests: [], verdicts: [], needsYou } });
        }
        if (path === '/v1/sessions/removed-session') return Response.json({ error: 'session_not_found' }, { status: 404 });
        if (input.earlierReturn && reviews.some(({ row }) => path === '/v1/artifacts/' + row.reviewId)) {
            input.earlierReturn.onReviewBodyRead(path.slice('/v1/artifacts/'.length));
        }
        if (path === '/v1/reviews/comments') return Response.json({ items: comments.map(storePlainReviewCommentFixture), cursor: null });
        if (path === '/v1/reviews/comments/mutations/prepare') {
            if (input.offlineDecision) throw new TypeError('Network request failed');
            const request = ReviewCommentPrepareMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
            const { commentId } = request.mutation.input as Readonly<{ commentId: string }>;
            const prior = storePlainReviewCommentFixture(comments.find(({ id }) => id === commentId)!);
            const derived = deriveReviewCommentStructuralMutationV1({ mutation: request.mutation, accountId: 'alice', actor: { kind: 'user', userId: 'alice' },
                current: [prior.structural], runtime: { now: () => 3, createId: prefix => `${prefix}-decision-${prior.structural.serverRevision}` } });
            prepared = ReviewCommentPrepareMutationResponseV1Schema.parse({ v: 1, request, receipt: 'decision', replayed: false, ...derived,
                records: derived.records.map(item => ({ ...item, previous: { structural: prior.structural, source: { v: 1, layout: 'canonical_v1', envelope: prior.sensitiveEnvelope } } })) });
            return Response.json(prepared);
        }
        if (path === '/v1/reviews/comments/mutations/commit') {
            const request = ReviewCommentCommitMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
            const stored = { v: 1 as const, structural: prepared!.records[0]!.structural, sensitiveEnvelope: request.records[0]!.sensitiveEnvelope };
            const opened = openStoredReviewCommentV1({ stored, mode: 'plain' });
            if (opened.status !== 'available') throw new Error('The decision must open');
            comments = comments.map(comment => comment.id === opened.comment.id ? opened.comment : comment);
            input.onCommit?.(opened.comment);
            if (input.loseDecisionReply) throw new TypeError('Network request failed after saving');
            return Response.json({ v: 1, comments: [stored], replayed: false, failed: [] });
        }
        if (input.onAccept && init?.method === 'POST' && path.endsWith('/accept')) {
            input.onAccept(path);
            acceptance = { acceptedBy: { bodyVersion: 2, displayName: null }, acceptedAt: 5 };
            return Response.json(acceptance);
        }
        if (path === '/v1/artifacts/letter/revisions/2') return Response.json({ bodyVersion: 2, body: encodePlainArtifactStoredContent({ body: stored(READ) }), ...returnDetails(2), ...(saysAcceptance(init) ? { acceptance } : {}), createdAt: 2, sizeBytes: 10 });
        if (path === '/v1/artifacts/letter/revisions/3' && input.newest === 3) return Response.json({ bodyVersion: 3, body: encodePlainArtifactStoredContent({ body: stored(NEWEST) }), ...(saysAcceptance(init) ? { acceptance: null } : {}), createdAt: 3, sizeBytes: 10 });
        // The Document and the Review themselves are read from the Home's own store.
        return null;
    } });
    fixture.artifacts.replaceStoredRow({
        ...plain('letter', input.prompt ? { v: 1, kind: 'prompt_doc.v2', title: 'Letter to the hosts' }
            : { kind: 'markdown', title: 'Letter to the hosts' }, stored(input.newest === 3 ? NEWEST : READ), input.newest),
        ...returnDetails(input.newest),
    });
    for (const { artifact } of reviews) fixture.artifacts.replaceStoredRow(artifact);
    if (input.shared) fixture.artifacts.seedAccountGrant('letter', 'alice', 'view');
    return fixture.render(input.page ?? <LetterPage bodyVersion={input.bodyVersion} />);
}

it('says under a version made after the last reading that it was not read, and what each sentence said before', async () => {
    const screen = await openLetter({ name: 'letter-newer', newest: 3 });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:cc')).not.toBeNull(), { timeout: 10_000 });
        expect(screen.getTextContent()).toContain(t('documentReview.notThisOne', { name: 'Claude', version: 2 }));
        // The sentence that still stands can be left; one that is gone keeps its finding and what it said.
        expect(screen.findHostByTestId('document-finding:bb.leave')).not.toBeNull();
        expect(screen.findHostByTestId('document-finding:cc.leave')).toBeNull();
        expect(screen.getTextContent()).toContain(t('documentReview.saidBefore', { text: 'Just write to us.' }));
        // A rewritten sentence keeps its finding where it stands now.
        expect(screen.getTextContent()).toContain(t('documentReview.saidBefore', { text: 'We will move everything over for you soon.' }));
        expect(screen.getTextContent()).toContain(t('documentReview.gone', { version: 3 }));
        expect(screen.findHostByTestId('document-finding:aa')).not.toBeNull();
        expect(screen.findHostByTestId('document-finding:aa.settled')).toBeNull();
        // Nobody has looked at this version, so nothing in it is called put right and nothing can be fixed from it.
        expect(screen.getTextContent()).not.toContain(t('documentReview.putRight'));
        expect(screen.findHostByTestId('document-review:fix')).toBeNull();
        expect(screen.findHostByTestId('document-review:have')).not.toBeNull();
    } finally { await screen.unmount(); }
});

it('keeps an earlier version and what was said about it readable on a phone, and only leads to the latest', async () => {
    width = 390;
    const readBodies: string[] = [];
    const screen = await openLetter({ name: 'letter-earlier', newest: 3, bodyVersion: EARLIER_RETURN.bodyVersion,
        rounds: [letterRound(1, 2, 'Alex', 1), letterRound(2, 2, 'Claude', 5), letterRound(3, 3, 'Robin', 7)],
        reportedAgain: true, earlierReturn: { onReviewBodyRead: reviewId => readBodies.push(reviewId) } });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:aa')).not.toBeNull(), { timeout: 10_000 });
        expect(screen.getTextContent()).toContain(t('documentReview.found', { name: 'Claude', count: 1 }));
        expect(readBodies).toEqual(['another-check', 'check']);
        expect(screen.findHostByTestId('artifact:earlierVersion')).not.toBeNull();
        expect(screen.findHostByTestId('artifact:viewLatest')).not.toBeNull();
        for (const id of ['document-finding:aa.leave', 'document-review:have', 'document-review:ask', 'document-review:fix']) expect(screen.findHostByTestId(id)).toBeNull();
    } finally { await screen.unmount(); }
});

it.each([1440, 390])('puts the fix among the actions of an opened result at %i, with saving behind the menu and one way to ask', async (at) => {
    width = at;
    const screen = await openLetter({ name: `letter-opened-${at}`, newest: 2, bodyVersion: 2 });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-review:fix')).not.toBeNull(), { timeout: 10_000 });
        // A phone pins them at the foot, so nobody scrolls to the letter's end for them.
        expect(screen.findHostByTestId('artifact:foot') !== null).toBe(at === 390);
        expect(screen.findHostByTestId('artifact:actions')).not.toBeNull();
        expect(screen.findHostByTestId('document-review:foot')).toBeNull();
        expect(['document-review:ask', 'artifact:askForChange'].filter(id => screen.findHostByTestId(id) !== null)).toHaveLength(1);
        expect(screen.findHostByTestId('artifact:download')).toBeNull();
        await screen.pressByTestIdAsync('artifact:more.trigger');
        await vi.waitFor(() => expect(screen.findHostByTestId('artifact:download')).not.toBeNull());
    } finally { await screen.unmount(); }
});

it('calls nothing put right in an opened result nobody read yet', async () => {
    const screen = await openLetter({ name: 'letter-opened-newer', newest: 3, bodyVersion: 3 });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:aa')).not.toBeNull(), { timeout: 10_000 });
        expect(screen.getTextContent()).toContain(t('documentReview.notThisOne', { name: 'Claude', version: 2 }));
        expect(screen.getTextContent()).toContain(t('documentReview.saidBefore', { text: 'We will move everything over for you soon.' }));
        expect(screen.getTextContent()).not.toContain(t('documentReview.putRight'));
    } finally { await screen.unmount(); }
});

it('takes a finding the person leaves out of what is asked for', async () => {
    const screen = await openLetter({ name: 'letter-leave', newest: 2 });
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('documentReview.fix', { count: 3 })), { timeout: 10_000 });
        await screen.pressByTestIdAsync('document-finding:aa.leave');
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:aa.left')).not.toBeNull());
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('documentReview.fix', { count: 2 })));
        expect(screen.getTextContent()).toContain(t('documentReview.found', { name: 'Claude', count: 2 }));
    } finally { await screen.unmount(); }
});

it('keeps another Review that still reads this version in sight, with a way to it, after a later one finished', async () => {
    const push = vi.fn();
    const page = inReviewTab(<LetterPage />, { push, replace: vi.fn(), back: vi.fn() });
    const screen = await openLetter({ name: 'two-reviews', newest: 2, page, rounds: [letterRound(1, 2, 'Claude', 5)],
        beside: [{ ...letterRound(1, 2, 'Sam', 1), state: 'running', finishedAt: null }] });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('documentReview.found', { name: 'Claude', count: 3 })));
    expect(screen.getTextContent()).toContain(t('documentReview.reading', { name: 'Sam', version: 2, count: 1 }));
    await screen.pressByTestIdAsync('document-review:running:another-check:open');
    const opened = new URL(String(push.mock.lastCall?.[0]), 'https://app.test');
    expect(opened.pathname).toBe('/reviews/another-check');
});

it('names the Review that ended last, also when it started first', async () => {
    const screen = await openLetter({ name: 'ended-last', newest: 2, rounds: [{ ...letterRound(1, 2, 'Claude', 1), finishedAt: 9 }],
        beside: [letterRound(1, 2, 'Sam', 5)] });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('documentReview.found', { name: 'Claude', count: 3 })));
});

it('does not let a stopped Review replace what another one found', async () => {
    const screen = await openLetter({ name: 'stopped-last', newest: 2, rounds: [letterRound(1, 2, 'Claude', 1)],
        beside: [{ ...letterRound(1, 2, 'Sam', 5), state: 'cancelled' }] });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('documentReview.found', { name: 'Claude', count: 3 })));
});

it('also shows the Review that still reads when the page was opened for the finished one', async () => {
    const page = <LetterPage bodyVersion={2} reviewAddress={{ reviewId: 'check', roundOrdinal: 1 }} />;
    const screen = await openLetter({ name: 'from-row', newest: 2, page, rounds: [letterRound(1, 2, 'Claude', 5)],
        beside: [{ ...letterRound(1, 2, 'Sam', 1), state: 'running', finishedAt: null }] });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('documentReview.reading', { name: 'Sam', version: 2, count: 1 })));
    expect(screen.getTextContent()).toContain(t('documentReview.found', { name: 'Claude', count: 3 }));
});

it('never calls a check that failed a check, and offers it again', async () => {
    const screen = await openLetter({ name: 'letter-failed', newest: 2, rounds: [{ ordinal: 1, state: 'failed', startedAt: 1, finishedAt: 2, reviewerIds: ['reviewer-1'], runs: [],
        reviewerDisplayNames: { 'reviewer-1': 'Claude' }, subject: { kind: 'document', artifactId: 'letter', bodyVersion: 2 } }] });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-review:have')).not.toBeNull(), { timeout: 10_000 });
        expect(screen.getTextContent()).toContain(t('reviewWalkthrough.collection.stateFailed'));
        expect(screen.getTextContent()).not.toContain(t('documentReview.nobodyYet'));
    } finally { await screen.unmount(); }
});

it('offers a Document nobody has read to a reader', async () => {
    const screen = await openLetter({ name: 'letter-unread', newest: 2, rounds: [] });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-review:have')).not.toBeNull(), { timeout: 10_000 });
        expect(screen.getTextContent()).toContain(t('documentReview.nobodyYet'));
    } finally { await screen.unmount(); }
});

it('shows that Leave it failed and restores the finding when the Home goes offline', async () => {
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    const screen = await openLetter({ name: 'letter-offline', newest: 2, offlineDecision: true });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:aa.leave')).not.toBeNull(), { timeout: 10_000 });
        await screen.pressByTestIdAsync('document-finding:aa.leave');
        await vi.waitFor(() => expect(alert).toHaveBeenCalled(), { timeout: 10_000 });
        expect(screen.findHostByTestId('document-finding:aa.leave')).not.toBeNull();
        expect(screen.findHostByTestId('document-finding:aa.undo')).toBeNull();
    } finally {
        alert.mockRestore();
        await screen.unmount();
    }
});

it('saves a double Leave and double Undo once each without reporting a failed choice', async () => {
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    const onCommit = vi.fn<(comment: ReviewCommentV1) => void>();
    const screen = await openLetter({ name: 'letter-double-decision', newest: 2, onCommit });
    const doublePress = async (testID: string) => {
        await vi.waitFor(() => expect(screen.findHostByTestId(testID)).not.toBeNull(), { timeout: 10_000 });
        await act(async () => {
            screen.pressByTestId(testID);
            screen.pressByTestId(testID);
        });
    };
    try {
        await doublePress('document-finding:aa.leave');
        await doublePress('document-finding:aa.undo');
        await vi.waitFor(() => expect(onCommit.mock.calls.map(([comment]) => comment.reviewTriageStatus)).toEqual(['reject', 'needs_refinement']));
        await act(async () => { await Promise.resolve(); });
        expect(screen.findHostByTestId('document-finding:aa.leave')).not.toBeNull();
        expect(screen.findHostByTestId('document-finding:aa.undo')).toBeNull();
        expect(alert).not.toHaveBeenCalled();
    } finally {
        alert.mockRestore();
        await screen.unmount();
    }
});

it('reloads a saved Leave when its reply is lost and lets its author Undo', async () => {
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    const onCommit = vi.fn<(comment: ReviewCommentV1) => void>();
    const screen = await openLetter({ name: 'letter-lost-decision-reply', newest: 2, loseDecisionReply: true, onCommit });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:aa.leave')).not.toBeNull(), { timeout: 10_000 });
        await screen.pressByTestIdAsync('document-finding:aa.leave');
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:aa.undo')).not.toBeNull(), { timeout: 10_000 });
        expect(onCommit).toHaveBeenCalledTimes(1);
        await screen.pressByTestIdAsync('document-finding:aa.undo');
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:aa.leave')).not.toBeNull(), { timeout: 10_000 });
        await vi.waitFor(() => expect(onCommit.mock.calls.map(([comment]) => comment.reviewTriageStatus)).toEqual(['reject', 'needs_refinement']));
    } finally {
        alert.mockRestore();
        await screen.unmount();
    }
});

function inReviewTab(page: React.ReactElement, navigation: DestinationNavigation) {
    return <DestinationInstanceContext.Provider value={{
        tabId: 'review', ref: { kind: 'review', params: { id: 'check' } }, pathname: reviewViewRoute('check'),
        focused: true, visible: true, isFocused: () => true, navigation,
    }}>{page}</DestinationInstanceContext.Provider>;
}

function expectReadVersion(href: unknown) {
    const url = new URL(String(href), 'https://app.test');
    expect(url.pathname).toBe('/artifacts/letter');
    expect(url.searchParams.get('bodyVersion')).toBe('2');
}

it('leads from the Review to the Document as it was read, with no walk through code and no fix in a folder', async () => {
    const { ReviewDetailHost } = await import('@/components/reviews/detail/ReviewDetailHost');
    const { ReviewDetailView } = await import('@/components/reviews/detail/ReviewDetailView');
    const push = vi.fn();
    const page = inReviewTab(<ReviewDetailHost reviewId="check" />, { push, replace: vi.fn(), back: vi.fn() });
    const screen = await openLetter({ name: 'letter-review', newest: 3, accepted: 'aa', page });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('review-finding-toggle:aa')).not.toBeNull(), { timeout: 10_000 });
        const { primaryAction, menu, tabs } = screen.findByType(ReviewDetailView).props;
        expect(primaryAction?.testID).toBe('review-detail:document');
        expect(tabs.map(({ id }: { id: string }) => id)).not.toContain('changes');
        expect((menu ?? []).map((item: Readonly<{ id: string }>) => item.id)).not.toContain('copy-fix-prompt');
        expect((menu ?? []).map((item: Readonly<{ id: string }>) => item.id)).not.toContain('hand-over');
        expect(screen.findHostByTestId('review-detail:implement-primary')).toBeNull();
        expect(screen.findHostByTestId('review-findings:one-by-one')).toBeNull();
        await screen.pressByTestIdAsync('review-finding-toggle:aa');
        await vi.waitFor(() => expect(screen.findHostByTestId('review-finding-passage')).not.toBeNull());
        expect(screen.getTextContent()).toContain('We will move everything over for you soon.');
        await act(async () => { await primaryAction?.onPress(); });
        expectReadVersion(push.mock.lastCall?.[0]);
    } finally { await screen.unmount(); }
});

it('opens an older reading of the same Document version from its Review address', async () => {
    const { ArtifactDetailScreen } = await import('@/app/(app)/artifacts/[id]');
    const { ReviewDetailRoute } = await import('@/app/(app)/reviews/[id]');
    const { ReviewDetailView } = await import('@/components/reviews/detail/ReviewDetailView');
    const { hrefForDestinationRef, resolveCompactAppDestinations, resolveDestinationRefFromHref } =
        await import('@/components/appShell/destinations/compactAppDestinationCatalog');
    const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
        search: true, externalSessions: false, inbox: false, workflows: false, friends: false,
    } });
    const push = vi.fn();
    const navigation = { push, replace: vi.fn(), back: vi.fn() };
    function at(href: string, page: React.ReactElement) {
        const ref = resolveDestinationRefFromHref(catalog, href);
        if (!ref) throw new Error(`No workspace destination for ${href}`);
        return <DestinationInstanceContext.Provider value={{
            tabId: 'reading', ref, pathname: new URL(href, 'https://app.test').pathname,
            focused: true, visible: true, isFocused: () => true, navigation,
        }}>{page}</DestinationInstanceContext.Provider>;
    }
    const reviewHref = reviewViewRoute('check', { roundOrdinal: 1 });
    const review = await openLetter({ name: 'letter-review-round', newest: 2, reportedAgain: true,
        rounds: [letterRound(1, 2, 'Alex', 1), letterRound(2, 2, 'Claude', 5)], page: at(reviewHref, <ReviewDetailRoute />) });
    try {
        await vi.waitFor(() => expect(review.findHostByTestId('review-finding-toggle:aa')).not.toBeNull(), { timeout: 10_000 });
        await act(async () => { await review.findByType(ReviewDetailView).props.primaryAction?.onPress(); });
    } finally { await review.unmount(); }

    const href = String(push.mock.lastCall?.[0]);
    const reloadHref = hrefForDestinationRef(catalog, resolveDestinationRefFromHref(catalog, href)!);
    for (const address of [href, reloadHref!]) {
        const document = await fixture!.render(at(address, <ArtifactDetailScreen />));
        try {
            await vi.waitFor(() => expect(document.getTextContent()).toContain(t('documentReview.found', { name: 'Alex', count: 3 })), { timeout: 10_000 });
        } finally { await document.unmount(); }
    }

    const missing = new URL(href, 'https://app.test');
    missing.searchParams.set('roundOrdinal', '17');
    const document = await fixture!.render(at(missing.pathname + missing.search, <ArtifactDetailScreen />));
    try {
        await vi.waitFor(() => expect(document.getTextContent()).toContain(t('runs.runDetails.savedReviewUnavailable')));
        expect(document.findHostByTestId('document-finding:aa')).toBeNull();
    } finally { await document.unmount(); }

    const back = await fixture!.render(at(reviewHref, <ReviewDetailRoute />));
    try {
        await vi.waitFor(() => expect(back.findHostByTestId('review-finding-toggle:aa')).not.toBeNull());
    } finally { await back.unmount(); }
});

it('sends an old link to the walk through code on to the Document', async () => {
    const { ReviewDetailHost } = await import('@/components/reviews/detail/ReviewDetailHost');
    const redirect = vi.fn();
    const page = inReviewTab(<ReviewDetailHost reviewId="check" oneByOne />, { redirect, push: vi.fn(), replace: vi.fn(), back: vi.fn() });
    const screen = await openLetter({ name: 'letter-walk', newest: 3, page });
    try {
        await vi.waitFor(() => expectReadVersion(redirect.mock.lastCall?.[0]), { timeout: 10_000 });
    } finally { await screen.unmount(); }
});

it('omits Undo for a choice made by another account on a shared Review', async () => {
    const screen = await openLetter({ name: 'letter-other-leave', newest: 2, leftByAnother: true });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:aa.left')).not.toBeNull(), { timeout: 10_000 });
        expect(screen.findHostByTestId('document-finding:aa.undo')).toBeNull();
    } finally { await screen.unmount(); }
});

it('keeps independently shared Review findings readable without offering Document changes to a view recipient', async () => {
    const screen = await openLetter({ name: 'letter-shared-view', newest: 2, shared: true });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:aa')).not.toBeNull(), { timeout: 10_000 });
        expect(screen.findHostByTestId('document-review:ask')).toBeNull();
        expect(screen.findHostByTestId('document-review:fix')).toBeNull();
        expect(screen.findHostByTestId('document-finding:aa.leave')).not.toBeNull();
    } finally { await screen.unmount(); }
});

it('withdraws a reading when its Review has been deleted since the list was read', async () => {
    const screen = await openLetter({ name: 'letter-review-deleted', newest: 2, reviewMissing: true });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-review:failed')).not.toBeNull(), { timeout: 10_000 });
        expect(screen.findHostByTestId('document-finding:aa')).toBeNull();
        expect(screen.findHostByTestId('document-review:fix')).toBeNull();
    } finally { await screen.unmount(); }
});

it('links a carried finding to its own edition after a newer edition also gets read', async () => {
    const rounds = [2, 3].map(version => ({ ordinal: version - 1, state: 'completed', startedAt: version, finishedAt: version + 1,
        reviewerIds: ['reviewer-1'], runs: [], reviewerDisplayNames: { 'reviewer-1': 'Claude' },
        subject: { kind: 'document', artifactId: 'letter', bodyVersion: version } }));
    const screen = await openLetter({ name: 'letter-read-again', newest: 3, rounds });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:bb')).not.toBeNull(), { timeout: 10_000 });
        expect(screen.findHostByTestId('document-finding:bb.version')).not.toBeNull();
        expect(screen.findHostByTestId('document-finding:bb.leave')).toBeNull();
    } finally { await screen.unmount(); }
});

it('keeps an undecided finding open when a later reading of the same words does not repeat it', async () => {
    const screen = await openLetter({ name: 'letter-same-words', newest: 2, rounds: [letterRound(1, 2, 'Claude', 1), letterRound(2, 2, 'Claude', 5)] });
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.glanceStillOpen')), { timeout: 10_000 });
        expect(screen.getTextContent()).not.toContain(t('documentReview.nothingElse'));
        expect(screen.getTextContent()).toContain(t('documentReview.fix', { count: 3 }));
    } finally { await screen.unmount(); }
});

it('lets the reader leave a finding reported again in a newer edition', async () => {
    const rounds = [2, 3].map(version => ({ ordinal: version - 1, state: 'completed', startedAt: version, finishedAt: version + 1,
        reviewerIds: ['reviewer-1'], runs: [], reviewerDisplayNames: { 'reviewer-1': 'Claude' },
        subject: { kind: 'document', artifactId: 'letter', bodyVersion: version } }));
    const screen = await openLetter({ name: 'letter-found-again', newest: 3, rounds, reportedAgain: true });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:bb')).not.toBeNull(), { timeout: 10_000 });
        expect(screen.findHostByTestId('document-finding:bb.leave')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('documentReview.fix', { count: 1 }));
        await screen.pressByTestIdAsync('document-finding:bb.leave');
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:bb.left')).not.toBeNull());
        expect(screen.findHostByTestId('document-review:fix')).toBeNull();
    } finally { await screen.unmount(); }
});

/** What stands on the page, in its order. */
function expectInOrder(text: string, parts: readonly string[]) {
    const places = parts.map(part => text.indexOf(part));
    expect(places, JSON.stringify(parts)).not.toContain(-1);
    expect(places).toEqual([...places].sort((left, right) => left - right));
}

it.each([1440, 390])('shows each finding of a saved prompt at its sentence and one about all of it after the text, and keeps the answer when reopened, at %i', async (at) => {
    width = at;
    let screen = await openLetter({ name: `letter-prompt-${at}`, newest: 2, bodyVersion: 2, prompt: true, whole: true });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:aa.leave')).not.toBeNull(), { timeout: 10_000 });
        const page = screen.getTextContent();
        expectInOrder(page, ['We will move everything over for you soon.', 'Say when.', 'Your old login keeps working.', 'Until when?',
            'Just write to us.', 'No address.', t('documentReview.wholeDocument'), 'It ends without a name.']);
        expect(page).not.toContain('createdAtMs');
        // As many as the Review itself lists.
        expect(page).toContain(t('documentReview.found', { name: 'Claude', count: 4 }));
        expect(page).toContain(t('documentReview.fix', { count: 4 }));
        for (const id of ['aa', 'dd']) {
            await screen.pressByTestIdAsync(`document-finding:${id}.leave`);
            await vi.waitFor(() => expect(screen.findHostByTestId(`document-finding:${id}.left`)).not.toBeNull());
        }
        await screen.unmount();
        screen = await fixture!.render(<LetterPage bodyVersion={2} />);
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:dd.left')).not.toBeNull(), { timeout: 10_000 });
        expect(screen.findHostByTestId('document-finding:aa.left')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('documentReview.fix', { count: 2 }));
    } finally { await screen.unmount(); }
});

it('finds the sentences of a saved prompt again in a version made after the reading', async () => {
    const screen = await openLetter({ name: 'letter-prompt-newer', newest: 3, bodyVersion: 3, prompt: true, whole: true });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('document-finding:bb.leave')).not.toBeNull(), { timeout: 10_000 });
        const page = screen.getTextContent();
        expect(page).toContain(t('documentReview.saidBefore', { text: 'We will move everything over for you soon.' }));
        // The one whose sentence went says so; the one that never had a sentence doesn't.
        expect(screen.findHostByTestId('document-finding:cc.settled')).not.toBeNull();
        expect(screen.findHostByTestId('document-finding:dd.settled')).toBeNull();
        expect(page).toContain('It ends without a name.');
    } finally { await screen.unmount(); }
});

it('asks for a finding about the whole Document without quoting a sentence', async () => {
    const { documentChangeRequestText } = await import('./DocumentReviewSteps');
    const whole = buildReviewCommentFixture({ id: 'dd', anchor: { kind: 'finding', runId: 'run-1', findingId: 'dd' },
        finding: { id: 'dd', title: 'It ends without a name.', summary: 'x', severity: 'low', category: 'docs' } });
    expect(documentChangeRequestText('Letter', [whole])).toBe(`${t('documentReview.askMessage', { count: 1, title: 'Letter' })}\n\nIt ends without a name.`);
});

it('leads from where a saved prompt is written to its Review, its findings and who accepted it', async () => {
    const { PromptDocEditorScreen } = await import('@/components/settings/prompts/docs/PromptDocEditorScreen');
    const push = vi.fn();
    const page = inReviewTab(<PromptDocEditorScreen artifactId="letter" />, { push, replace: vi.fn(), back: vi.fn() });
    const screen = await openLetter({ name: 'letter-prompt-editor', newest: 2, prompt: true, whole: true, acceptedBefore: true, page });
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('documentReview.found', { name: 'Claude', count: 4 })), { timeout: 10_000 });
        const version = screen.findAll(node => node.props.accessibilityRole === 'link' && node.props.accessibilityLabel === t('documentReview.see', { version: 2 }))[0]!;
        await act(async () => { version.props.onPress(); });
        expectReadVersion(push.mock.lastCall?.[0]);
        // The Home says who accepted it, though this App never listed its Documents.
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('sessionWork.allResults.acceptedByYou', { version: 2 })));
    } finally { await screen.unmount(); }
});

it('does not call a newly saved version of a prompt accepted because the one before was', async () => {
    const { PromptDocEditorScreen } = await import('@/components/settings/prompts/docs/PromptDocEditorScreen');
    const page = inReviewTab(<PromptDocEditorScreen artifactId="letter" />, { push: vi.fn(), replace: vi.fn(), back: vi.fn() });
    const screen = await openLetter({ name: 'letter-prompt-saved-again', newest: 3, prompt: true, acceptedBefore: true, page });
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('documentReview.notThisOne', { name: 'Claude', version: 2 })), { timeout: 10_000 });
        expect(screen.findHostByTestId('artifact:accepted')).toBeNull();
    } finally { await screen.unmount(); }
});

it('is quiet under a saved prompt nobody has read, and has it reviewed from the menu, but not while something there is unsaved', async () => {
    const { PromptDocEditorScreen } = await import('@/components/settings/prompts/docs/PromptDocEditorScreen');
    // The start sheet is loaded on demand, so it holds the Modal the testkit put in place.
    const show = vi.spyOn((await import('@/modal')).Modal, 'show').mockReturnValue('start');
    const page = inReviewTab(<PromptDocEditorScreen artifactId="letter" />, { push: vi.fn(), replace: vi.fn(), back: vi.fn() });
    const screen = await openLetter({ name: 'letter-prompt-unread', newest: 2, prompt: true, rounds: [], page });
    const entry = () => (screen.findByType(PageHeaderMenu).props.actions as readonly PageHeaderMenuAction[]).find(({ id }) => id === 'review');
    try {
        await vi.waitFor(() => expect(entry()?.title).toBe(t('documentReview.have')), { timeout: 10_000 });
        expect(screen.findHostByTestId('document-review')).toBeNull();
        expect(screen.findHostByTestId('document-review:have')).toBeNull();
        await act(async () => { await entry()!.onSelect(); });
        await vi.waitFor(() => expect(show).toHaveBeenCalled(), { timeout: 10_000 });
        expect(show.mock.lastCall?.[0]).toMatchObject({ props: { draft: { subject: { kind: 'document', artifactId: 'letter', bodyVersion: 2 } } } });
        await act(async () => { screen.changeTextByTestId('promptDoc.title', 'Letter to every host'); });
        expect(entry()).toBeUndefined();
    } finally { await screen.unmount(); show.mockRestore(); }
});

it('accepts a saved prompt on the page of its version', async () => {
    const accepted: string[] = [];
    const screen = await openLetter({ name: 'letter-prompt-accept', newest: 2, bodyVersion: 2, prompt: true, rounds: [], onAccept: path => accepted.push(path) });
    try {
        await vi.waitFor(() => expect(screen.findHostByTestId('artifact:accept')).not.toBeNull(), { timeout: 10_000 });
        await screen.pressByTestIdAsync('artifact:accept');
        await vi.waitFor(() => expect(screen.findHostByTestId('artifact:accepted')).not.toBeNull());
        expect(accepted).toEqual(['/v1/artifacts/letter/revisions/2/accept']);
        expect(screen.findHostByTestId('artifact:accept')).toBeNull();
    } finally { await screen.unmount(); }
});
