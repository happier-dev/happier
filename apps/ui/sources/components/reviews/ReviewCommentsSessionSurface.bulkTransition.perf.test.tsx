import * as React from 'react';
import type { View as NativeView, ViewProps } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';

import {
    buildReviewCommentFixture,
    createDeferred,
    flushHookEffects,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { createRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resetReviewRunCommentsForTests } from '@/sync/domains/reviews/comments/reviewRunComments';

const panelCounters = vi.hoisted(() => new Map<string, ReturnType<typeof createRenderCommitCounter>>());

vi.mock('react-native', async () => {
    const React = await import('react');
    const { createRenderCommitCounter, useRenderCommitCounter } = await import('@/dev/testkit/performance/counts');
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const native = await createReactNativeWebMock();
    const View = React.forwardRef<NativeView, ViewProps>((props, ref) => {
        const id = props.testID ?? '';
        const counter = React.useMemo(() => {
            const next = createRenderCommitCounter();
            if (id.endsWith('-panel')) {
                panelCounters.set(id, next);
            }
            return next;
        }, [id]);
        useRenderCommitCounter(counter);
        return React.createElement(native.View, { ...props, ref });
    });
    return { ...native, View };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});
vi.mock('@/components/ui/text/Text', async () => (await import('@/dev/testkit/mocks/uiText')).createUiTextModuleMock());
vi.mock('@/components/ui/popover/Popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string, params?: Record<string, unknown>) => {
        if (key === 'files.reviewComments.durable.count') return String(params?.count ?? '');
        if (key === 'files.reviewComments.durable.bulkFailure') {
            return `${String(params?.commentId ?? '')}:${String(params?.errorCode ?? '')}`;
        }
        return key;
    },
}));

const { ReviewCommentsPanel } = await import('./ReviewCommentsPanel');
const { ReviewCommentsSessionSurface } = await import('./ReviewCommentsSessionSurface');

function makeComment(overrides: Partial<ReviewCommentV1> & Pick<ReviewCommentV1, 'id'>): ReviewCommentV1 {
    return buildReviewCommentFixture({
        id: overrides.id,
        threadId: overrides.threadId ?? overrides.id,
        reviewId: overrides.reviewId,
        projectId: overrides.projectId ?? 'project-1',
        sessionId: overrides.sessionId ?? 'session-1',
        state: overrides.state ?? 'open',
        body: overrides.body ?? `Body for ${overrides.id}`,
        createdAt: overrides.createdAt ?? 1_000,
        updatedAt: overrides.updatedAt ?? 1_000,
        serverRevision: overrides.serverRevision ?? 1,
        ...overrides,
    });
}

function makeActionFailure(errorCode: string, message: string): Error {
    return Object.assign(new Error(message), {
        ok: false as const,
        errorCode,
        error: message,
    });
}

describe('ReviewCommentsSessionSurface concurrent bulkTransition mounted cost and partial-failure ordering contracts', () => {
    beforeEach(() => {
        panelCounters.clear();
        resetReviewRunCommentsForTests();
    });

    afterEach(async () => {
        await standardCleanup();
        resetReviewRunCommentsForTests();
        vi.restoreAllMocks();
    });

    it('dispatches all disjoint state groups concurrently and commits mounted updates in one batched store/render wave', async () => {
        const cOpen = makeComment({ id: 'c-open', state: 'open' });
        const cDelegated = makeComment({ id: 'c-delegated', state: 'delegated' });
        const cPending = makeComment({ id: 'c-pending', state: 'pending_review' });

        const deferredsByState = new Map<string, ReturnType<typeof createDeferred<unknown>>>();
        const allDeferreds: Array<ReturnType<typeof createDeferred<unknown>>> = [];
        const bulkStatesInFlight: string[] = [];
        let listReads = 0;
        let autoResolveCleanup = false;

        const execute = vi.fn(async (actionId: ActionId, input: unknown) => {
            if (actionId === 'reviews.comments.list') {
                listReads += 1;
                return {
                    items: [cOpen, cDelegated, cPending],
                    cursor: null,
                };
            }
            if (actionId === 'reviews.comments.bulkTransition') {
                const payload = input as { expectedState: string; commentIds: string[] };
                bulkStatesInFlight.push(payload.expectedState);
                if (autoResolveCleanup) {
                    return { bulkActionId: 'b-cleanup', updated: [], failed: [] };
                }
                const deferred = createDeferred<unknown>();
                deferredsByState.set(payload.expectedState, deferred);
                allDeferreds.push(deferred);
                return deferred.promise;
            }
            throw new Error(`Unexpected action ${actionId}`);
        });

        const unresolvedCounts: Array<number | null> = [];
        const screen = await renderScreen(
            <ReviewCommentsSessionSurface
                scope={{ serverId: 'srv-1', accountId: 'acc-1' }}
                projectId="project-1"
                sessionId="session-1"
                execute={execute}
                onUnresolvedCountChange={(count) => unresolvedCounts.push(count)}
                testID="review-comments-concurrent"
            />,
        );
        await flushHookEffects();

        expect(listReads).toBe(1);
        expect(unresolvedCounts.at(-1)).toBe(3);

        const panelCounter = panelCounters.get('review-comments-concurrent-panel');
        expect(panelCounter).toBeDefined();
        panelCounter!.reset();
        unresolvedCounts.length = 0;

        const button = screen.findByTestId('review-comments-concurrent-panel-bulk-resolve');
        let pressPromise: Promise<unknown> | undefined;
        await act(async () => {
            pressPromise = Promise.resolve(button?.props?.onPress?.());
            await Promise.resolve();
            await Promise.resolve();
        });

        try {
            // All 3 disjoint state groups must be dispatched concurrently before the first resolves.
            expect(bulkStatesInFlight).toEqual(['open', 'delegated', 'pending_review']);
            expect(listReads).toBe(1);

            // Settle out of order (pending_review -> open -> delegated) and verify single batched store/render transition.
            await act(async () => {
                deferredsByState.get('pending_review')!.resolve({
                    bulkActionId: 'b-pending',
                    updated: [{ ...cPending, state: 'resolved', serverRevision: 2 }],
                    failed: [],
                });
                deferredsByState.get('open')!.resolve({
                    bulkActionId: 'b-open',
                    updated: [{ ...cOpen, state: 'resolved', serverRevision: 2 }],
                    failed: [],
                });
                deferredsByState.get('delegated')!.resolve({
                    bulkActionId: 'b-delegated',
                    updated: [{ ...cDelegated, state: 'resolved', serverRevision: 2 }],
                    failed: [],
                });
                await pressPromise;
            });

            // One batched write wave: unresolved count transitions straight to 0 with no intermediate 2 -> 1 flickers.
            expect(unresolvedCounts).toEqual([0]);
            expect(panelCounter!.read().renders).toBeLessThanOrEqual(2);
            expect(listReads).toBe(1);
            expect(execute).toHaveBeenCalledTimes(4);
            expect(screen.findByType<typeof ReviewCommentsPanel>(ReviewCommentsPanel).props.comments).toHaveLength(0);
        } finally {
            autoResolveCleanup = true;
            await act(async () => {
                for (const d of allDeferreds) {
                    d.resolve({ bulkActionId: 'b-cleanup', updated: [], failed: [] });
                }
                await pressPromise?.catch(() => undefined);
            });
        }
    });

    it('preserves partial successes and deterministic group-order failure reporting when middle group rejects out-of-order', async () => {
        const cOpen = makeComment({ id: 'c-open', state: 'open' });
        const cDelegated = makeComment({ id: 'c-delegated', state: 'delegated' });
        const cPending = makeComment({ id: 'c-pending', state: 'pending_review' });

        const deferredsByState = new Map<string, ReturnType<typeof createDeferred<unknown>>>();
        const allDeferreds: Array<ReturnType<typeof createDeferred<unknown>>> = [];
        const bulkStatesInFlight: string[] = [];
        let autoResolveCleanup = false;

        const execute = vi.fn(async (actionId: ActionId, input: unknown) => {
            if (actionId === 'reviews.comments.list') {
                return {
                    items: [cOpen, cDelegated, cPending],
                    cursor: null,
                };
            }
            if (actionId === 'reviews.comments.bulkTransition') {
                const payload = input as { expectedState: string; commentIds: string[] };
                bulkStatesInFlight.push(payload.expectedState);
                if (autoResolveCleanup) {
                    return { bulkActionId: 'b-cleanup', updated: [], failed: [] };
                }
                const deferred = createDeferred<unknown>();
                deferredsByState.set(payload.expectedState, deferred);
                allDeferreds.push(deferred);
                return deferred.promise;
            }
            throw new Error(`Unexpected action ${actionId}`);
        });

        const unresolvedCounts: Array<number | null> = [];
        const screen = await renderScreen(
            <ReviewCommentsSessionSurface
                scope={{ serverId: 'srv-partial', accountId: 'acc-partial' }}
                projectId="project-1"
                sessionId="session-1"
                execute={execute}
                onUnresolvedCountChange={(count) => unresolvedCounts.push(count)}
                testID="review-comments-partial"
            />,
        );
        await flushHookEffects();
        unresolvedCounts.length = 0;

        const button = screen.findByTestId('review-comments-partial-panel-bulk-resolve');
        let pressPromise: Promise<unknown> | undefined;
        await act(async () => {
            pressPromise = Promise.resolve(button?.props?.onPress?.());
            await Promise.resolve();
            await Promise.resolve();
        });

        try {
            expect(bulkStatesInFlight).toEqual(['open', 'delegated', 'pending_review']);

            // Settle out of order: group 3 succeeds first, group 2 rejects second, group 1 succeeds last.
            await act(async () => {
                deferredsByState.get('pending_review')!.resolve({
                    bulkActionId: 'bulk-pending',
                    updated: [{ ...cPending, state: 'resolved', serverRevision: 2 }],
                    failed: [{ commentId: 'c-pending-partial', errorCode: 'review_comment_invalid_transition', error: 'Invalid transition' }],
                });
                deferredsByState.get('delegated')!.reject(
                    makeActionFailure('delegated_group_failed', 'Delegated group failed'),
                );
                deferredsByState.get('open')!.resolve({
                    bulkActionId: 'bulk-open',
                    updated: [{ ...cOpen, state: 'resolved', serverRevision: 2 }],
                    failed: [{ commentId: 'c-open-partial', errorCode: 'review_comment_conflict', error: 'Revision conflict' }],
                });
                await pressPromise;
            });

            // Both succeeded groups (1 & 3) remain transitioned while failed group 2 stays active.
            expect(unresolvedCounts).toEqual([1]);
            const panelProps = screen.findByType<typeof ReviewCommentsPanel>(ReviewCommentsPanel).props;
            expect(panelProps.comments.map((comment) => comment.id)).toEqual(['c-delegated']);

            // Per-comment partial failures preserve deterministic group order (open before pending_review),
            // NOT wall-clock settlement order (pending_review resolved first).
            expect(panelProps.bulkTransitionResult).toEqual({
                bulkActionId: 'bulk-pending',
                failed: [
                    { commentId: 'c-open-partial', errorCode: 'review_comment_conflict' },
                    { commentId: 'c-pending-partial', errorCode: 'review_comment_invalid_transition' },
                ],
            });
            const text = screen.getTextContent();
            const openFailureOffset = text.indexOf('c-open-partial:review_comment_conflict');
            const pendingFailureOffset = text.indexOf('c-pending-partial:review_comment_invalid_transition');
            expect(openFailureOffset).toBeGreaterThanOrEqual(0);
            expect(pendingFailureOffset).toBeGreaterThan(openFailureOffset);

            // Surface-level mutation error deterministically displays group 2's typed failure code.
            expect(screen.findByTestId('review-comments-partial-mutation-error')).toBeDefined();
            const errorCard = screen.findAllByType(SurfaceStateCard)
                .find((node) => node.props.diagnosticCode === 'delegated_group_failed');
            expect(errorCard).toBeDefined();
        } finally {
            autoResolveCleanup = true;
            await act(async () => {
                for (const d of allDeferreds) {
                    d.resolve({ bulkActionId: 'b-cleanup', updated: [], failed: [] });
                }
                await pressPromise?.catch(() => undefined);
            });
        }
    });

    it('reports the first failing group error deterministically even when a later group rejects first', async () => {
        const cOpen = makeComment({ id: 'c-open', state: 'open' });
        const cDelegated = makeComment({ id: 'c-delegated', state: 'delegated' });
        const cPending = makeComment({ id: 'c-pending', state: 'pending_review' });

        const deferredsByState = new Map<string, ReturnType<typeof createDeferred<unknown>>>();
        const allDeferreds: Array<ReturnType<typeof createDeferred<unknown>>> = [];
        const bulkStatesInFlight: string[] = [];
        let autoResolveCleanup = false;

        const execute = vi.fn(async (actionId: ActionId, input: unknown) => {
            if (actionId === 'reviews.comments.list') {
                return {
                    items: [cOpen, cDelegated, cPending],
                    cursor: null,
                };
            }
            if (actionId === 'reviews.comments.bulkTransition') {
                const payload = input as { expectedState: string; commentIds: string[] };
                bulkStatesInFlight.push(payload.expectedState);
                if (autoResolveCleanup) {
                    return { bulkActionId: 'b-cleanup', updated: [], failed: [] };
                }
                const deferred = createDeferred<unknown>();
                deferredsByState.set(payload.expectedState, deferred);
                allDeferreds.push(deferred);
                return deferred.promise;
            }
            throw new Error(`Unexpected action ${actionId}`);
        });

        const screen = await renderScreen(
            <ReviewCommentsSessionSurface
                scope={{ serverId: 'srv-multi-err', accountId: 'acc-multi-err' }}
                projectId="project-1"
                sessionId="session-1"
                execute={execute}
                testID="review-comments-multi-err"
            />,
        );
        await flushHookEffects();

        const button = screen.findByTestId('review-comments-multi-err-panel-bulk-resolve');
        let pressPromise: Promise<unknown> | undefined;
        await act(async () => {
            pressPromise = Promise.resolve(button?.props?.onPress?.());
            await Promise.resolve();
            await Promise.resolve();
        });

        try {
            expect(bulkStatesInFlight).toEqual(['open', 'delegated', 'pending_review']);

            // Group 3 rejects FIRST in wall-clock time, group 2 succeeds, group 1 rejects LAST.
            await act(async () => {
                deferredsByState.get('pending_review')!.reject(
                    makeActionFailure('third_group_error', 'Third group failed first'),
                );
                deferredsByState.get('delegated')!.resolve({
                    bulkActionId: 'bulk-delegated',
                    updated: [{ ...cDelegated, state: 'resolved', serverRevision: 2 }],
                    failed: [],
                });
                deferredsByState.get('open')!.reject(
                    makeActionFailure('first_group_error', 'First group failed last'),
                );
                await pressPromise;
            });

            // Group 2's succeeded update is preserved.
            const panelProps = screen.findByType<typeof ReviewCommentsPanel>(ReviewCommentsPanel).props;
            expect(panelProps.comments.map((comment) => comment.id)).toEqual(['c-open', 'c-pending']);

            // Error presentation deterministically reports group 1's error, NOT group 3's earlier rejection.
            const errorCard = screen.findAllByType(SurfaceStateCard)
                .find((node) => node.props.kind === 'error');
            expect(errorCard?.props.diagnosticCode).toBe('first_group_error');
        } finally {
            autoResolveCleanup = true;
            await act(async () => {
                for (const d of allDeferreds) {
                    d.resolve({ bulkActionId: 'b-cleanup', updated: [], failed: [] });
                }
                await pressPromise?.catch(() => undefined);
            });
        }
    });
});
