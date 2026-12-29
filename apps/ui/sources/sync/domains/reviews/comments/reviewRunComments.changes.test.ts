import { observeReviewCommentChanges } from './commentChanges';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { buildReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { loadReviewRunComments, readReviewRunComments, recordReviewCommentWrites, resetReviewRunCommentsForTests, subscribeReviewRunComments } from './reviewRunComments';
const comment = (accountId: string, overrides: Partial<ReviewCommentV1> = {}) => buildReviewCommentFixture({ id: 'finding', accountId,
    sessionId: 'sess_1', runId: 'run_1', serverRevision: 3, ...overrides });
afterEach(() => resetReviewRunCommentsForTests());
it('admits reused earlier-round findings into their loaded appearance run window', async () => {
    const scope = { serverId: 'reused-finding-home', accountId: 'reader' };
    const target = { scope, reviewId: 'reused-review', runId: 'current-round' };
    await loadReviewRunComments({ ...target, execute: async () => ({ items: [], cursor: null }) });
    const reused = comment('author', { reviewId: target.reviewId,
        appearances: [{ roundOrdinal: 2, runId: target.runId, reviewerId: 'reviewer' }] });
    recordReviewCommentWrites([reused], scope);
    expect(readReviewRunComments(target).comments).toEqual([reused]);
});
it('surfaces a targeted read failure without discarding retained comments', async () => {
    const scope = { serverId: 'failed-review-home', accountId: 'reader' };
    const target = { scope, sessionId: 'session', runId: 'run', reviewId: 'failed-review' };
    const held = comment('author', { reviewId: target.reviewId });
    await loadReviewRunComments({ ...target, execute: async () => ({ items: [held], cursor: null }) });
    const failed = vi.fn();
    const release = observeReviewCommentChanges({ ...target,
        readComments: () => readReviewRunComments(target).comments,
        execute: async () => { throw new Error('offline'); },
        reload: async () => { throw new Error('unexpected list reload'); }, onReadFailed: failed });
    try {
        publishHomeAccountChange(scope.serverId, [target.reviewId], { changeKinds: ['artifact'],
            reviewCommentChanges: [{ reviewId: target.reviewId, commentId: held.id, serverRevision: 4, state: 'dismissed' }] });
        await vi.waitFor(() => expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'offline' })));
        expect(readReviewRunComments(target).comments).toEqual([held]);
    } finally { release(); }
});
    it('refreshes a remotely changed finding once for all mounted readers and ignores held revisions and other Reviews', async () => {
        let current = comment('account-b', { reviewId: 'review-a', reviewTriageStatus: 'accept' });
        let finishRead!: () => void;
        const heldRead = new Promise<void>(resolve => { finishRead = resolve; });
        const reads: string[] = [];
        const execute = async (_action: string, input: unknown) => {
            expect(input).toMatchObject({ reviewId: 'review-a' });
            reads.push((input as { commentId: string }).commentId);
            await heldRead;
            return { comment: current };
        };
        const scope = { serverId: 'review-home', accountId: 'account-b' };
        const target = { scope, sessionId: 'sess_1', runId: 'run_1', reviewId: 'review-a' };
        await loadReviewRunComments({ ...target, execute: async () => ({ items: [current], cursor: null }) });
        const observe = () => observeReviewCommentChanges({ scope, execute,
            readComments: () => readReviewRunComments(target).comments, reload: async () => { throw new Error('unexpected broad reload'); } });
        const releases = [observe(), observe()];
        const wake = (reviewId: string, revision: number) => publishHomeAccountChange(scope.serverId, [reviewId], {
            changeKinds: ['artifact'], reviewCommentChanges: [{ reviewId, commentId: current.id,
                serverRevision: revision, state: 'dismissed', reviewTriageStatus: 'accept' }],
        });
        try {
            wake('review-b', 4);
            wake('review-a', 3);
            expect(reads).toEqual([]);
            current = { ...current, state: 'dismissed', serverRevision: 4 };
            wake('review-a', 4);
            await vi.waitFor(() => expect(reads).toEqual([current.id]));
            finishRead();
            await vi.waitFor(() => expect(readReviewRunComments(target).comments[0]).toMatchObject({ state: 'dismissed', reviewTriageStatus: 'accept' }));
            wake('review-a', 4);
            expect(reads).toEqual([current.id]);
        } finally { releases.forEach(release => release()); }
        wake('review-a', 5);
        expect(reads).toEqual([current.id]);
    });


it('refreshes new appearances at the same decision revision for every mounted reader', async () => {
    const scope = { serverId: 'appearance-home', accountId: 'reader' };
    const target = { scope, reviewId: 'appearance-review' };
    const held = comment('author', { reviewId: target.reviewId });
    const updated = comment('author', { reviewId: target.reviewId,
        appearances: [{ roundOrdinal: 2, runId: 'later-run', reviewerId: 'reviewer' }] });
    await loadReviewRunComments({ ...target, execute: async () => ({ items: [held], cursor: null }) });
    const reads = vi.fn(async () => ({ comment: updated }));
    const reload = vi.fn(async () => undefined);
    const observe = () => observeReviewCommentChanges({ ...target, execute: reads,
        readComments: () => readReviewRunComments(target).comments, reload });
    const releases = [observe(), observe()];
    try {
        publishHomeAccountChange(scope.serverId, [target.reviewId], { changeKinds: ['artifact'],
            reviewCommentChanges: [{ reviewId: target.reviewId, commentId: held.id,
                serverRevision: held.serverRevision, state: held.state, appearanceCount: updated.appearances!.length }] });
        await vi.waitFor(() => expect(readReviewRunComments(target).comments[0]?.appearances).toEqual(updated.appearances));
        expect(reads).toHaveBeenCalledTimes(1);
        publishHomeAccountChange(scope.serverId, [target.reviewId], { changeKinds: ['artifact'],
            reviewCommentChanges: [{ reviewId: target.reviewId, commentId: held.id,
                serverRevision: held.serverRevision, state: held.state, appearanceCount: updated.appearances!.length }] });
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(reads).toHaveBeenCalledTimes(1);
        expect(reload).not.toHaveBeenCalled();
    } finally { releases.forEach(release => release()); }
});

it('keeps the latest finding appearances in both windows after a stale reload', async () => {
    const scope = { serverId: 'stale-appearance-home', accountId: 'reader' };
    const firstWindow = { scope, reviewId: 'stale-appearance-review', sessionId: 'sess_1' };
    const secondWindow = { ...firstWindow, runId: 'run_1' };
    const older = comment('author', { reviewId: firstWindow.reviewId,
        appearances: [{ roundOrdinal: 1, runId: 'run_1', reviewerId: 'reviewer' }] });
    const latest = { ...older, appearances: [...older.appearances!, { roundOrdinal: 2, runId: 'run_2', reviewerId: 'reviewer' }] };
    for (const window of [firstWindow, secondWindow]) {
        await loadReviewRunComments({ ...window, execute: async () => ({ items: [older], cursor: null }) });
    }
    let completeReload!: () => void;
    const pending = new Promise<void>(resolve => { completeReload = resolve; });
    const reload = loadReviewRunComments({ ...firstWindow, execute: async () => {
        await pending;
        return { items: [older], cursor: null };
    } });
    const release = observeReviewCommentChanges({ ...secondWindow, execute: async () => ({ comment: latest }),
        readComments: () => readReviewRunComments(secondWindow).comments,
        reload: async () => { throw new Error('unexpected broad reload'); } });
    try {
        publishHomeAccountChange(scope.serverId, [firstWindow.reviewId], { changeKinds: ['artifact'],
            reviewCommentChanges: [{ reviewId: firstWindow.reviewId, commentId: older.id, serverRevision: older.serverRevision,
                state: older.state, appearanceCount: latest.appearances.length }] });
        await vi.waitFor(() => expect(readReviewRunComments(secondWindow).comments[0]?.appearances).toEqual(latest.appearances));
        completeReload();
        await reload;
        for (const window of [firstWindow, secondWindow]) {
            expect(readReviewRunComments(window).comments[0]?.appearances).toEqual(latest.appearances);
        }
    } finally { completeReload(); release(); }
});

it('reads the later appearance when its push arrives during an earlier targeted response', async () => {
    const scope = { serverId: 'appearance-burst-home', accountId: 'reader' };
    const target = { scope, reviewId: 'appearance-burst-review' };
    const held = comment('author', { reviewId: target.reviewId });
    const first = comment('author', { reviewId: target.reviewId,
        appearances: [{ roundOrdinal: 1, runId: 'first', reviewerId: 'reviewer' }] });
    const latest = comment('author', { reviewId: target.reviewId,
        appearances: [...first.appearances!, { roundOrdinal: 2, runId: 'second', reviewerId: 'reviewer' }] });
    await loadReviewRunComments({ ...target, execute: async () => ({ items: [held], cursor: null }) });
    let completeFirst!: () => void;
    const firstResponse = new Promise<void>(resolve => { completeFirst = resolve; });
    const reads = vi.fn(async () => ({ comment: latest }));
    reads.mockImplementationOnce(async () => { await firstResponse; return { comment: first }; });
    const release = observeReviewCommentChanges({ ...target, execute: reads,
        readComments: () => readReviewRunComments(target).comments,
        reload: async () => { throw new Error('unexpected broad reload'); } });
    const wake = (appearanceCount: number) => publishHomeAccountChange(scope.serverId, [target.reviewId], { changeKinds: ['artifact'],
        reviewCommentChanges: [{ reviewId: target.reviewId, commentId: held.id,
            serverRevision: held.serverRevision, state: held.state, appearanceCount }] });
    try {
        wake(1);
        await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(1));
        wake(2);
        completeFirst();
        await vi.waitFor(() => expect(readReviewRunComments(target).comments[0]?.appearances).toEqual(latest.appearances));
        expect(reads).toHaveBeenCalledTimes(2);
    } finally { completeFirst(); release(); }
});

it.each([2, 20])('reconciles %i pushed findings with one selected read and one window publication', async (size) => {
    const scope = { serverId: 'finding-wave-home', accountId: 'reader' };
    const target = { scope, reviewId: 'finding-wave-review' };
    const held = Array.from({ length: size }, (_, i) => comment('author', {
        id: `finding-${i}`, reviewId: target.reviewId,
    }));
    const current = held.map((item, index) => index % 2 === 0
        ? { ...item, serverRevision: item.serverRevision + 1 }
        : { ...item, appearances: [{ roundOrdinal: 2, runId: 'later-run', reviewerId: 'reviewer' }] });
    await loadReviewRunComments({ ...target, execute: async () => ({ items: held, cursor: 'next-page' }) });
    const publish = vi.fn();
    const unsubscribe = subscribeReviewRunComments(target, publish);
    const execute = vi.fn(async (action: string, input: unknown) =>
        action === 'reviews.comments.get'
            ? { comment: current.find(item => item.id === (input as { commentId: string }).commentId) }
            : { items: current, cursor: null });
    const reload = vi.fn(async () => {});
    const observe = () => observeReviewCommentChanges({ ...target, execute, reload,
        readComments: () => readReviewRunComments(target).comments });
    const releases = [observe(), observe()];
    const push = () => publishHomeAccountChange(scope.serverId, [target.reviewId], {
        changeKinds: ['artifact'],
        reviewCommentChanges: current.map(item => ({ reviewId: target.reviewId, commentId: item.id,
            serverRevision: item.serverRevision, state: item.state, appearanceCount: item.appearances?.length })),
    });
    try {
        push();
        await vi.waitFor(() => expect(readReviewRunComments(target)).toMatchObject({ comments: current, cursor: 'next-page' }));
        expect(execute.mock.calls).toEqual([['reviews.comments.list', expect.objectContaining({
            reviewId: target.reviewId, commentIds: current.map(item => item.id), includeHistory: true,
        })]]);
        expect(publish).toHaveBeenCalledTimes(1);
        push();
        await Promise.resolve();
        expect(execute).toHaveBeenCalledTimes(1);
        expect(publish).toHaveBeenCalledTimes(1);
        expect(reload).not.toHaveBeenCalled();
    } finally {
        releases.forEach(release => release());
        unsubscribe();
    }
});
