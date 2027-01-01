import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { buildReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { buildReviewTriageTransitionRequestV1 } from '@happier-dev/protocol/reviews/comments/triageTransition';
import type { ReviewTriageStatus } from '@happier-dev/protocol/reviews/reviewTriageStatus';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { useReviewQuestionRuns } from '../detail/useReviewQuestionRuns';
import { useReviewFindingsModel } from './useReviewFindingsModel';
import type { ReviewFindingsMember } from './useReviewFindingsModel';
import { ReviewFindingBody } from './ReviewFindingBody';
import { ReviewFindingRow, reviewFindingDecisionLabel } from '@/components/sessions/reviews/findings/ReviewFindingRow';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

afterEach(standardCleanup);

it('reads retained run findings once for follow-up when durable roots already own the list', async () => {
    let findingReads = 0;
    const member: ReviewFindingsMember = { runId: 'retained', backendId: 'codex', reviewerLabel: 'Codex',
        get findings() { findingReads++; return []; }, commentByFindingId: new Map(), originalByFindingId: {},
        threadsByFindingId: {}, sessionId: null, followUp: { available: true }, threadRefsByFindingId: {}, questions: [], assumptions: [] };
    const root = buildReviewCommentFixture({ id: 'durable', reviewId: 'durable-review', findingIdentity: '1'.repeat(64),
        finding: { id: 'durable', title: 'Durable finding', summary: 'Saved', severity: 'high', category: 'correctness' } });
    const members = [member];
    const record = { round: { reviewId: 'durable-review', roundOrdinal: 1, startedAt: 1, state: 'completed' as const, reviewerIds: [] }, comments: [root] };
    const hook = await renderHook(() => useReviewFindingsModel({ members, record,
        reviewerCount: 1, scope: null, accountLifetime: null, serverId: null, sessionId: null, canAct: false,
        pending: {}, onDecideComment: async () => false }));
    try {
        expect(hook.getCurrent().rows.map(row => row.rowId)).toEqual(['durable']);
        expect(findingReads).toBe(1);
    } finally { await hook.unmount(); }
});

it('changes only the pending finding projection while retaining the other rows and their fields', async () => {
    const comments = ['first', 'second'].map((id, index) => buildReviewCommentFixture({ id, reviewId: 'pending-review',
        findingIdentity: String(index + 1).repeat(64),
        finding: { id, title: id, summary: id, severity: 'high', category: 'correctness' } }));
    const record = { round: { reviewId: 'pending-review', roundOrdinal: 1, startedAt: 1, state: 'completed' as const, reviewerIds: [] }, comments };
    const members: readonly ReviewFindingsMember[] = [];
    const onDecideComment = async () => true;
    const hook = await renderHook(({ pending }: { pending: Readonly<Record<string, ReviewTriageStatus>> }) =>
        useReviewFindingsModel({ members, record, reviewerCount: 0, scope: null, accountLifetime: null, serverId: null,
            sessionId: null, canAct: true, pending, onDecideComment }), { initialProps: { pending: {} } });
    try {
        const previous = hook.getCurrent().rows;
        await hook.rerender({ pending: { first: 'accept' } });
        const current = hook.getCurrent().rows;
        expect(current.find(row => row.rowId === 'first')?.decision).toBe('accept');
        expect(current.find(row => row.rowId === 'second')).toBe(previous.find(row => row.rowId === 'second'));
        expect(current.find(row => row.rowId === 'first')?.reviewers).toBe(previous.find(row => row.rowId === 'first')?.reviewers);
    } finally { await hook.unmount(); }
});

it('sends selected durable root identities to one bulk writer and refuses View writes', async () => {
    const root = buildReviewCommentFixture({ id: 'selected-root', reviewId: 'bulk-review', findingIdentity: '1'.repeat(64),
        finding: { id: 'engine-local', title: 'Selected finding', summary: 'Selected', severity: 'high', category: 'correctness' } });
    const other = { ...root, id: 'other-root', threadId: 'other-root', findingIdentity: '2'.repeat(64) };
    const writes: unknown[] = [];
    let refused = false;
    let returnRefusal = false;
    const failure = parseActionExecuteFailure({ ok: false, errorCode: 'review_comment_conflict', error: 'Refresh the Review before changing these decisions.',
        requestId: 'bulk-refusal', details: { reason: 'revision_changed', privateDiagnostic: 'secret transport detail' },
        failureCause: { phase: 'reviews.comments.bulkTransition', errorClass: 'HttpStatusError', errorCode: 'review_comment_conflict', httpStatus: 409 } })!;
    const hook = await renderHook(({ canAct }) => useReviewFindingsModel({ members: [], reviewerCount: 0,
        record: { round: { reviewId: root.reviewId!, roundOrdinal: 1, startedAt: 1, state: 'completed', reviewerIds: [] }, comments: [root, other] },
        scope: null, accountLifetime: null, serverId: null, sessionId: null, canAct, pending: {}, onDecideComment: async () => false,
        onBulkDecideComments: async (commentIds, decision) => {
            if (refused) {
                if (returnRefusal) return { updated: [], failed: [...commentIds], failure };
                throw failure;
            }
            writes.push({ commentIds, decision }); return { updated: [...commentIds], failed: [] };
        },
    }), { initialProps: { canAct: false } });
    try {
        await act(async () => { await hook.getCurrent().onDecideMany([root.id], 'defer'); });
        expect(writes).toEqual([]);
        await hook.rerender({ canAct: true });
        await act(async () => { await hook.getCurrent().onDecideMany([root.id], 'defer'); });
        expect(writes).toEqual([{ commentIds: [root.id], decision: 'defer' }]);
        refused = true;
        await act(async () => { await hook.getCurrent().onDecideMany([root.id], 'accept'); });
        expect(hook.getCurrent().error).toBe('Refresh the Review before changing these decisions.');
        expect(hook.getCurrent()).toMatchObject({ failure: { errorCode: 'review_comment_conflict', requestId: 'bulk-refusal',
            details: { reason: 'revision_changed' }, failureCause: { phase: 'reviews.comments.bulkTransition' } } });
        returnRefusal = true;
        await act(async () => { await hook.getCurrent().onDecideMany([root.id], 'accept'); });
        expect(hook.getCurrent().error).toBe(failure.error);
        expect(hook.getCurrent().failure).toEqual(failure);
        refused = false;
        await act(async () => { await hook.getCurrent().onDecideMany([root.id], 'accept'); });
        expect(hook.getCurrent().error).toBeNull();
        expect(hook.getCurrent().failure).toBeNull();
    } finally { await hook.unmount(); }
});

it.each(['page', 'card'] as const)('keeps a View recipient’s persisted decision readable without offering decision writes in %s', async density => {
    const root = buildReviewCommentFixture({ id: 'view-root', reviewId: 'view-review', findingIdentity: 'c'.repeat(64),
        state: 'dismissed', reviewTriageStatus: 'accept',
        finding: { id: 'view-finding', title: 'Retained decision', summary: 'Still readable', severity: 'high', category: 'correctness' } });
    const writes: string[] = [];
    function Finding() {
        const model = useReviewFindingsModel({ members: [], reviewerCount: 0,
            record: { round: { reviewId: root.reviewId!, roundOrdinal: 1, startedAt: 1, state: 'completed', reviewerIds: [] }, comments: [root] },
            scope: null, accountLifetime: null, serverId: null, sessionId: null, canAct: false, pending: {},
            onDecideComment: async () => { writes.push(root.id); return true; } });
        return <>{model.rows.map(row => <ReviewFindingRow key={row.rowId} {...row} density={density} divided={false}
            decisionDisabled={!row.decidable} decisionNote={null} onDecide={model.onDecide} pendingQuestion={null}
            expanded onToggleExpanded={() => {}} onAsk={model.onAsk} />)}</>;
    }
    const screen = await renderScreen(<Finding />);
    try {
        expect(JSON.stringify(screen.tree.toJSON())).toContain(reviewFindingDecisionLabel('reject'));
        expect(screen.findAll(node => typeof node.props.onPress === 'function'
            && String(node.props.testID ?? '').startsWith('review-finding-triage:'))).toHaveLength(0);
        expect(writes).toEqual([]);
    } finally { await screen.unmount(); }
});

it('withdraws a dismissed durable finding from Implement when a later bulk transition retains its older acceptance', async () => {
    // Captured shape: QA-REVIEWS-1/nov19-resume15-counted-native-comments.json, root 26d/rev5.
    const root = buildReviewCommentFixture({ id: 'bulk-dismissed-root', reviewId: 'review-bulk-dismissal', roundOrdinal: 2,
        findingIdentity: 'a'.repeat(64), state: 'open', reviewTriageStatus: 'accept', serverRevision: 3,
        finding: { id: 'total-subtraction', title: 'Total subtracts each price', summary: 'The reducer subtracts instead of adding.',
            severity: 'medium', category: 'correctness', filePath: 'total.ts', startLine: 2 } });
    const unavailable = buildReviewCommentFixture({ id: 'legacy-root', reviewId: root.reviewId, roundOrdinal: 2,
        findingIdentity: 'b'.repeat(64), state: 'dismissed' });
    const requests: ReturnType<typeof buildReviewTriageTransitionRequestV1>[] = [];
    const hook = await renderHook(({ comment, pending }: { comment: ReviewCommentV1; pending: Readonly<Record<string, ReviewTriageStatus>> }) => useReviewFindingsModel({ members: [], reviewerCount: 0,
        record: { round: { reviewId: root.reviewId!, roundOrdinal: 2, startedAt: 1, state: 'running', reviewerIds: [] }, comments: [comment, unavailable] },
        scope: null, accountLifetime: null, serverId: null, sessionId: null, canAct: true, pending,
        onDecideComment: async ({ comment }, decision) => {
            requests.push(buildReviewTriageTransitionRequestV1({ comment, decision, clientMutationId: 'reopen-dismissed' }));
            return true;
        } }), { initialProps: { comment: root, pending: {} } });
    try {
        expect(hook.getCurrent().rows.map(row => row.rowId)).toEqual([root.id]);
        expect(hook.getCurrent().unavailableFindings.map(comment => comment.id)).toEqual([unavailable.id]);
        expect(hook.getCurrent().implement.count).toBe(1);
        const dismissed = { ...root, state: 'dismissed' as const, serverRevision: 5 };
        await hook.rerender({ comment: dismissed, pending: {} });
        expect(hook.getCurrent().implement.count).toBe(0);
        expect(hook.getCurrent().implement.destinationDisabled).toBe(true);
        expect(hook.getCurrent().rows[0]?.decision).toBe('reject');
        await act(async () => { hook.getCurrent().onDecide(root.id, 'accept'); });
        expect(requests).toEqual([expect.objectContaining({ commentId: root.id, expectedState: 'dismissed',
            expectedServerRevision: 5, toState: 'open', reviewTriageStatus: 'accept' })]);
        await hook.rerender({ comment: dismissed, pending: { [root.id]: 'accept' } });
        expect(hook.getCurrent().rows[0]?.decision).toBe('accept');
        expect(hook.getCurrent().implement.destinationDisabled).toBe(true);
        await hook.rerender({ comment: { ...root, state: 'resolved', serverRevision: 6 }, pending: {} });
        // Resolved: the decision stays accepted, but the fix landed, so it is Fixed and nothing is left to implement.
        expect(hook.getCurrent().rows[0]).toMatchObject({ decision: 'accept', fixed: true, decisionEditable: false });
        expect(hook.getCurrent().implement.count).toBe(0);
    } finally { await hook.unmount(); }
});

it('links Session findings by saved Review comment identity and leaves unbound development findings without a task target', async () => {
    const finding = { id: 'engine-finding', title: 'A finding', summary: 'Private body', severity: 'high' as const, category: 'correctness' as const };
    const unbound = { ...finding, id: 'development-finding' };
    const root = buildReviewCommentFixture({ id: 'saved-comment', reviewId: 'review-session', findingId: finding.id });
    const development = buildReviewCommentFixture({ id: 'unbound-comment', findingId: unbound.id });
    const member = { runId: 'run', backendId: 'codex', reviewerLabel: 'Codex', findings: [finding, unbound],
        commentByFindingId: new Map([[finding.id, root], [unbound.id, development]]), originalByFindingId: {}, threadsByFindingId: {},
        sessionId: 'session', followUp: { available: true as const }, threadRefsByFindingId: {}, questions: [], assumptions: [] };
    const hook = await renderHook(() => useReviewFindingsModel({ members: [member], reviewerCount: 1,
        scope: null, accountLifetime: null, serverId: null, sessionId: 'session', canAct: true, pending: {}, onDecideComment: async () => true }));
    try {
        expect(hook.getCurrent().rows.map(row => ({ rowId: row.rowId, taskOrigin: row.taskOrigin }))).toEqual([
            { rowId: finding.id, taskOrigin: { reviewId: root.reviewId, findingIds: [root.id] } },
            { rowId: unbound.id, taskOrigin: null },
        ]);
    } finally { await hook.unmount(); }
});

it('uses a durable finding root once across reviewers and rounds, then writes its current decision by comment identity', async () => {
    const round = { reviewId: 'review-1', roundOrdinal: 2, startedAt: 1, reviewerIds: ['first', 'second'], state: 'completed' as const };
    const root = {
        ...buildReviewCommentFixture({ id: 'durable-root', body: 'An older projection', engineId: 'codex' }),
        reviewId: round.reviewId,
        findingId: 'source-finding',
        findingIdentity: 'f'.repeat(64),
        findingSeverity: 'high' as const,
        scopeAttribution: 'pre_existing' as const,
        finding: { id: 'source-finding', title: 'A defect', summary: 'Preserve the **scope**.',
            category: 'correctness' as const, severity: 'high' as const, scopeAttribution: 'pre_existing' as const,
            patch: '--- a.ts\n+++ a.ts\n@@ -1 +1 @@\n-wrong\n+right' },
        reviewTriageStatus: 'defer' as const,
        appearances: [
            { roundOrdinal: 1, reviewerId: 'first', runId: 'run-1' },
            { roundOrdinal: 2, reviewerId: 'first', runId: 'run-2' },
            { roundOrdinal: 2, reviewerId: 'second', runId: 'run-3' },
        ],
    };
    const reply = buildReviewCommentFixture({ id: 'reply', parentCommentId: root.id, threadId: root.id });
    const lower = { ...root, id: 'lower-root', threadId: 'lower-root', findingIdentity: 'e'.repeat(64),
        finding: { ...root.finding, id: 'lower-finding', title: 'A smaller issue', severity: 'low' as const },
        findingSeverity: 'low' as const, appearances: [{ roundOrdinal: 2, reviewerId: 'first', runId: 'run-2' }] };
    const onDecideComment = vi.fn(async () => true);
    const params = {
        members: [],
        reviewerCount: round.reviewerIds.length,
        record: { round, comments: [lower, root, reply] },
        scope: null,
        accountLifetime: null,
        serverId: null,
        sessionId: null,
        canAct: true,
        pending: {},
        onDecideComment,
    };
    const hook = await renderHook(() => useReviewFindingsModel(params));
    try {
        const result = hook.getCurrent();
        expect(result.rows).toEqual([expect.objectContaining({
            rowId: root.id,
            taskOrigin: { reviewId: round.reviewId, findingIds: [root.id] },
            finding: expect.objectContaining({ title: 'A defect', scopeAttribution: 'pre_existing', category: 'correctness', patch: root.finding.patch }),
            decision: 'defer',
            appearance: 'still_there',
            askContext: null,
        }), expect.objectContaining({ rowId: lower.id, appearance: 'new' })]);
        result.onDecide(root.id, 'accept');
        await vi.waitFor(() => expect(onDecideComment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            comment: expect.objectContaining({ id: root.id, reviewId: round.reviewId }),
        }), 'accept'));
    } finally {
        await hook.unmount();
    }
});

it('shows an edited current comment body beside its original finding evidence and retires redacted content', async () => {
    const comment = buildReviewCommentFixture({ id: 'edited-root', reviewId: 'review-edit', findingIdentity: 'd'.repeat(64),
        bodyVersion: 2, body: 'Current explanation after review.',
        finding: { id: 'original', title: 'Original title', summary: 'Original explanation.', category: 'correctness', severity: 'high',
            filePath: 'src/a.ts', evidence: 'Original verification.', patch: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new' } });
    function Finding({ comment }: { comment: ReviewCommentV1 }) {
        const model = useReviewFindingsModel({ members: [], reviewerCount: 1,
            record: { round: { reviewId: 'review-edit', roundOrdinal: 1, startedAt: 1, state: 'completed', reviewerIds: ['first'] }, comments: [comment] },
            scope: null, accountLifetime: null, serverId: null, sessionId: null, canAct: false, pending: {},
            onDecideComment: async () => false });
        return <>{model.rows.map(row => <ReviewFindingBody key={row.rowId} rowId={row.rowId}
            finding={row.finding} currentBodyMarkdown={row.currentBodyMarkdown} reviewers={row.reviewers} conversation={null} />)}</>;
    }
    const screen = await renderScreen(<Finding comment={comment} />);
    try {
        const rendered = JSON.stringify(screen.tree.toJSON());
        expect(rendered).toContain('Current explanation after review.');
        expect(rendered).not.toContain('Original explanation.');
        expect(rendered).toContain('Original verification.');
        expect(screen.findAllByType(ReviewFindingBody)[0]?.props.finding.patch).toBe(comment.finding?.patch);
        await screen.update(<Finding comment={{ ...comment, body: '', finding: undefined }} />);
        expect(screen.findHostByTestId(`review-finding-body:${comment.id}`)).toBeNull();
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain('Current explanation after review.');
    } finally { await screen.unmount(); }
});

it('answers the selected reviewer question even when another reviewer cannot take follow-ups', async () => {
    const serverId = 'retained-home';
    storage.getState().applySessions([createSessionFixture({ id: 'retained-session', serverId })]);
    const question = { id: 'session-question', text: 'Which Account?', status: 'open' as const, findingIds: [] };
    const available: ReviewFindingsMember = { runId: 'session-run', backendId: 'claude', reviewerLabel: 'Claude',
        sessionId: 'retained-session', followUp: { available: true }, questions: [question], assumptions: [],
        findings: [], commentByFindingId: new Map(), originalByFindingId: {}, threadsByFindingId: {}, threadRefsByFindingId: {} };
    const unavailable: ReviewFindingsMember = { ...available, runId: 'detached-run', sessionId: null, reviewerLabel: 'Detached reviewer',
        followUp: { available: false, reason: 'No retained Session' }, questions: [] };
    const hook = await renderHook(() => useReviewFindingsModel({ members: [available, unavailable], reviewerCount: 2,
        scope: null, accountLifetime: null, serverId, sessionId: null, canAct: true, pending: {},
        onDecideComment: async () => false }));
    try {
        expect(hook.getCurrent().followUp.available).toBe(false);
        await act(async () => { hook.getCurrent().setReplyToQuestion({ member: available, question }); });
        expect(hook.getCurrent().dockRecipient.label).toBe('Claude');
        expect(hook.getCurrent().followUp.available).toBe(true);
        await act(async () => { hook.getCurrent().setReplyToQuestion(null); });
        expect(hook.getCurrent().followUp.available).toBe(false);
    } finally { await hook.unmount(); }
});

it('keeps native finding replies readable from the shared comment window without a Session follow-up target', async () => {
    const root = buildReviewCommentFixture({ id: 'native-thread-root', reviewId: 'review-thread', findingIdentity: 'a'.repeat(64),
        finding: { id: 'engine-local', title: 'Threaded finding', summary: 'Root explanation', category: 'correctness', severity: 'high' } });
    const first = buildReviewCommentFixture({ id: 'native-reply-first', reviewId: root.reviewId, threadId: root.threadId,
        parentCommentId: root.id, body: 'First persisted reply', createdAt: 10 });
    const nested = buildReviewCommentFixture({ id: 'native-reply-nested', reviewId: root.reviewId, threadId: root.threadId,
        parentCommentId: first.id, body: 'Later nested reply', createdAt: 20 });
    const other = buildReviewCommentFixture({ id: 'unrelated-reply', reviewId: root.reviewId, threadId: 'another-root',
        parentCommentId: 'another-root', body: 'Unrelated thread content' });
    function Finding({ comments }: { comments: readonly ReviewCommentV1[] }) {
        const model = useReviewFindingsModel({ members: [], reviewerCount: 1,
            record: { round: { reviewId: 'review-thread', roundOrdinal: 1, startedAt: 1, state: 'completed', reviewerIds: ['first'] }, comments },
            scope: null, accountLifetime: null, serverId: null, sessionId: null, canAct: false, pending: {},
            onDecideComment: async () => false });
        return <>{model.rows.map(row => <ReviewFindingRow key={row.rowId} {...row} density="page" divided={false}
            decisionDisabled={!row.decidable} decisionNote={null} onDecide={model.onDecide} pendingQuestion={null}
            expanded onToggleExpanded={() => {}} onAsk={model.onAsk} />)}</>;
    }
    const screen = await renderScreen(<Finding comments={[nested, root, other, first]} />);
    try {
        const rendered = JSON.stringify(screen.tree.toJSON());
        expect(rendered).toContain(first.body);
        expect(rendered).toContain(nested.body);
        expect(rendered.indexOf('First persisted reply')).toBeLessThan(rendered.indexOf('Later nested reply'));
        expect(rendered).not.toContain(other.body);
        expect(screen.findHostByTestId(`review-finding-ask-field:${root.id}`)).toBeNull();
        await screen.update(<Finding comments={[root, { ...first, body: 'Edited persisted reply', serverRevision: 2 }, nested]} />);
        expect(JSON.stringify(screen.tree.toJSON())).toContain('Edited persisted reply');
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain('First persisted reply');
        await screen.update(<Finding comments={[root, { ...first, flags: { redacted: true }, serverRevision: 3 }, nested]} />);
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain('First persisted reply');
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain('Edited persisted reply');
        expect(JSON.stringify(screen.tree.toJSON())).toContain('Later nested reply');
    } finally { await screen.unmount(); }
});

it('keeps the two source Sessions on their respective findings when opening a saved workflow round', async () => {
    const runId = 'workflow-run';
    const reviewers = [
        { reviewerId: 'step-1-reviewer-1', sessionId: 'session-one', name: 'First Session', backendId: 'claude' },
        { reviewerId: 'step-2-reviewer-1', sessionId: 'session-two', name: 'Second Session', backendId: 'claude' },
    ];
    const round = {
        reviewId: 'saved-review', ordinal: 1, roundOrdinal: 1, state: 'completed' as const, startedAt: 1, finishedAt: 2,
        runs: [{ kind: 'workflow' as const, runId }],
        reviewerIds: reviewers.map(reviewer => reviewer.reviewerId),
        reviewerDisplayNames: Object.fromEntries(reviewers.map(reviewer => [reviewer.reviewerId, reviewer.name])),
        reviewerAgentIds: Object.fromEntries(reviewers.map(reviewer => [reviewer.reviewerId, reviewer.backendId])),
        reviewerQuestionSummaries: reviewers.map(({ reviewerId, backendId }) => ({
            reviewerId, runRef: { runId, callId: reviewerId, backendId }, questions: [], assumptions: [],
        })),
    };
    const comments = reviewers.map(({ reviewerId, sessionId }, index) => buildReviewCommentFixture({
        id: sessionId, reviewId: round.reviewId, findingIdentity: String(index + 1).repeat(64),
        appearances: [{ roundOrdinal: 1, runId, reviewerId, sessionId }],
        finding: { id: sessionId, title: sessionId, summary: 'Saved finding', severity: 'high', category: 'correctness' },
    }));
    const hook = await renderHook(() => {
        const { members } = useReviewQuestionRuns({ runs: round.runs, round, accountLifetime: null, enabled: true });
        return useReviewFindingsModel({ members, record: { round, comments }, reviewerCount: reviewers.length,
            scope: null, accountLifetime: null, serverId: null, sessionId: null, canAct: false, pending: {},
            onDecideComment: async () => false });
    });
    try {
        const attributionFor = (id: string) => hook.getCurrent().rows.find(row => row.rowId === id)?.attribution;
        expect(attributionFor('session-one')?.label).toContain('First Session');
        expect(attributionFor('session-two')?.label).toContain('Second Session');
        expect(attributionFor('session-one')?.backendIds).toEqual(['claude']);
        expect(attributionFor('session-two')?.backendIds).toEqual(['claude']);
    } finally { await hook.unmount(); }
});

it('names who found a finding whenever the round had several reviewers, the same way for saved and run findings (N7)', async () => {
    // Saved roots as the round owner records them: each finding carries the appearance of the reviewer that reported it.
    const comments = [
        buildReviewCommentFixture({ id: 'by-claude', reviewId: 'attribution-review', findingIdentity: '1'.repeat(64),
            appearances: [{ roundOrdinal: 3, runId: 'run-claude', reviewerId: 'step-1-reviewer-1' }],
            finding: { id: 'by-claude', title: 'Claude only', summary: 'One reviewer', severity: 'high', category: 'correctness' } }),
        buildReviewCommentFixture({ id: 'by-both', reviewId: 'attribution-review', findingIdentity: '2'.repeat(64),
            appearances: [{ roundOrdinal: 3, runId: 'run-claude', reviewerId: 'step-1-reviewer-1' },
                { roundOrdinal: 3, runId: 'run-codex', reviewerId: 'step-1-reviewer-2' }],
            finding: { id: 'by-both', title: 'Both', summary: 'Two reviewers', severity: 'high', category: 'correctness' } }),
        // Nobody found it in the opened round: it keeps the name of who reported it last.
        buildReviewCommentFixture({ id: 'earlier', reviewId: 'attribution-review', findingIdentity: '3'.repeat(64),
            appearances: [{ roundOrdinal: 1, runId: 'run-old-claude', reviewerId: 'step-1-reviewer-1' },
                { roundOrdinal: 2, runId: 'run-old-codex', reviewerId: 'step-1-reviewer-2' }],
            finding: { id: 'earlier', title: 'Earlier', summary: 'An earlier round', severity: 'high', category: 'correctness' } }),
    ];
    const round = { reviewId: 'attribution-review', roundOrdinal: 3, startedAt: 1, state: 'completed' as const,
        reviewerIds: ['step-1-reviewer-1', 'step-1-reviewer-2'],
        reviewerDisplayNames: { 'step-1-reviewer-1': 'Claude', 'step-1-reviewer-2': 'Codex' } };
    const members: readonly ReviewFindingsMember[] = [];
    const hook = await renderHook(() => useReviewFindingsModel({ members, record: { round, comments }, reviewerCount: 2,
        scope: null, accountLifetime: null, serverId: null, sessionId: null, canAct: false, pending: {}, onDecideComment: async () => false }));
    try {
        const attributionOf = (rowId: string) => hook.getCurrent().rows.find(row => row.rowId === rowId)?.attribution?.label ?? null;
        expect(attributionOf('by-claude')).toBe('Claude');
        expect(attributionOf('by-both')).not.toBeNull();
        expect(attributionOf('earlier')).toBe('Codex');
    } finally { await hook.unmount(); }
    // One reviewer in the round: nobody to tell apart, so no attribution.
    const solo = await renderHook(() => useReviewFindingsModel({ members, record: { round: { ...round, reviewerIds: ['step-1-reviewer-1'] },
        comments: [comments[0]!] }, reviewerCount: 1, scope: null, accountLifetime: null, serverId: null, sessionId: null, canAct: false,
        pending: {}, onDecideComment: async () => false }));
    try { expect(solo.getCurrent().rows[0]?.attribution).toBeNull(); } finally { await solo.unmount(); }
});
