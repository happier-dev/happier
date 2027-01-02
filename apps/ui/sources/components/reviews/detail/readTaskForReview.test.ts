import { beforeEach, expect, it, vi } from 'vitest';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import {
    TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1,
    TRIAGE_RESOLVE_RESOURCE_ACTION_REF_V1,
    TRIAGE_TASKS_READ_ORIGIN_REVIEW_ACTION_LOCAL_ID_V1,
} from '@happier-dev/triage-protocol/v1';
import { INTERNAL_TASK_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', () => ({ createFrontDoorActionExecute: () => execute }));

const lifetime = {
    scope: { serverId: 'home', accountId: 'person' },
    isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
} as unknown as ServerAccountScopeLifetime;
const task = { taskId: 'task-1', ownerAccountId: 'person' } as const;
const reviewId = 'review-1';

function todo(overrides: Readonly<Record<string, unknown>> = {}) {
    return {
        id: task.taskId, title: 'Review task', done: false, createdAt: 1, updatedAt: 1,
        state: 'unstarted' as const, ownerAccountId: task.ownerAccountId, ...overrides,
    };
}

function setup(options: Readonly<{
    todo: Record<string, unknown>;
    origin?: unknown;
    originError?: string;
    resolvedReviewId?: string;
    reviewedHead?: string;
    resolveError?: string;
    resolveUnavailable?: boolean;
    detailUnavailable?: boolean;
    detailError?: string;
}>): void {
    const fixture = createTriageSourceV1Fixture();
    const entryRef = { source: fixture.configuredInstance.instance.source, ...fixture.getInput.localRef };
    const locator = fixture.getResult.kind === 'present' ? fixture.getResult.locator : fixture.getInput.lastKnownLocator;
    const resolved = {
        kind: 'resolved' as const, entryRef, sourceInstance: fixture.configuredInstance.instance, locator,
    };
    execute.mockImplementation(async (actionId: unknown, input: unknown) => {
        // Vitest may invoke a mock with no arguments during cleanup. It is not a dispatched Action.
        if (actionId === undefined && input === undefined) {
            return { ok: true, result: { v: 1, originReview: null } };
        }
        if (actionId === INTERNAL_TASK_READ_ACTION_ID_V1) {
            return { ok: true, result: { status: 'applied', scope: lifetime.scope, todo: options.todo } };
        }
        const localId = (input as { action?: { localId?: string } } | undefined)?.action?.localId;
        if (localId === TRIAGE_TASKS_READ_ORIGIN_REVIEW_ACTION_LOCAL_ID_V1) {
            return options.originError === undefined
                ? { ok: true, result: options.origin ?? { v: 1, originReview: null } }
                : { ok: false, errorCode: options.originError };
        }
        if (localId === TRIAGE_RESOLVE_RESOURCE_ACTION_REF_V1.localId) {
            if (options.resolveUnavailable) return { ok: true, result: { kind: 'unavailable', code: 'sourceUnavailable', remedy: 'Connect the source' } };
            return options.resolveError === undefined
                ? { ok: true, result: resolved }
                : { ok: false, errorCode: options.resolveError };
        }
        if (localId === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
            if (options.detailError) return { ok: false, errorCode: options.detailError };
            if (options.detailUnavailable) return { ok: true, result: { kind: 'unavailable' } };
            const requestedHead = (input as { input?: { returnedReviewHead?: string } }).input?.returnedReviewHead;
            const headMatches = requestedHead === undefined || requestedHead === options.reviewedHead;
            return { ok: true, result: {
                kind: 'read', instance: fixture.configuredInstance, linkedSessions: [],
                ...(headMatches && options.resolvedReviewId !== undefined
                    ? { admittedReview: { reviewId: options.resolvedReviewId, roundOrdinal: 1 } }
                    : {}),
            } };
        }
        throw new Error(`unexpected action ${JSON.stringify({ actionId, input, localId })}`);
    });
}

beforeEach(() => execute.mockReset());

it('returns a matching stored result before consulting relation readers', async () => {
    const value = todo({ results: [{ artifactId: reviewId, bodyVersion: 1 }] });
    setup({ todo: value });
    const { readTaskForReview } = await import('./readTaskForReview');

    await expect(readTaskForReview({ lifetime, task, reviewId, signal: new AbortController().signal }))
        .resolves.toEqual({ todo: value, relation: 'returnedResult' });
    expect(execute).toHaveBeenCalledTimes(1);
});

it('returns the origin relation when it is the only matching relation', async () => {
    const value = todo();
    setup({ todo: value, origin: { v: 1, originReview: { reviewId, findingIds: ['finding-1'] } } });
    const { readTaskForReview } = await import('./readTaskForReview');

    await expect(readTaskForReview({ lifetime, task, reviewId, signal: new AbortController().signal }))
        .resolves.toEqual({ todo: value, relation: 'origin' });
});

it('uses the returned pull request relation before the origin when both match', async () => {
    const value = todo({ handoff: {
        prRef: { url: 'https://github.com/acme/repo/pull/17' }, kind: 'leave_in_review', taskId: task.taskId,
        attempt: { sessionId: 'worker-session' },
    } });
    setup({ todo: value, origin: { v: 1, originReview: { reviewId, findingIds: ['finding-1'] } }, resolvedReviewId: reviewId });
    const { readTaskForReview } = await import('./readTaskForReview');

    await expect(readTaskForReview({ lifetime, task, reviewId, signal: new AbortController().signal }))
        .resolves.toEqual({ todo: value, relation: 'returnedPullRequest' });
    const localIds = execute.mock.calls.slice(1).map(([, input]) => (input as { action?: { localId?: string } }).action?.localId);
    expect(localIds).toEqual([
        TRIAGE_RESOLVE_RESOURCE_ACTION_REF_V1.localId,
        TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1,
    ]);
});

it('finds the Review for the saved Task head and excludes a newer Review of the same pull request', async () => {
    const returnedHead = 'a'.repeat(40);
    const value = todo({ handoff: {
        prRef: { url: 'https://github.com/acme/repo/pull/17', headSha: returnedHead },
        kind: 'leave_in_review', taskId: task.taskId, attempt: { sessionId: 'worker-session' },
    } });
    const { readTaskForReview } = await import('./readTaskForReview');
    const read = () => readTaskForReview({ lifetime, task, reviewId, signal: new AbortController().signal });
    setup({ todo: value, resolvedReviewId: reviewId, reviewedHead: returnedHead });
    await expect(read()).resolves.toEqual({ todo: value, relation: 'returnedPullRequest' });
    setup({ todo: value, resolvedReviewId: reviewId, reviewedHead: 'b'.repeat(40) });
    await expect(read()).resolves.toEqual({ errorCode: 'task_subject_not_found' });
});

it('carries the exact Review round with the returned head', async () => {
    const url = 'https://github.com/acme/repo/pull/17';
    const head = 'a'.repeat(40);
    const value = todo({ handoff: { prRef: { url, headSha: head }, kind: 'leave_in_review', taskId: task.taskId,
        attempt: { sessionId: 'worker-session' } } });
    const { readTaskForReview } = await import('./readTaskForReview');
    const read = (roundOrdinal: number) => readTaskForReview({ lifetime, task, reviewId, roundOrdinal, signal: new AbortController().signal });
    setup({ todo: value, reviewedHead: head, resolvedReviewId: reviewId });
    await expect(read(1)).resolves.toEqual({ todo: value, relation: 'returnedPullRequest' });
    expect(execute).toHaveBeenLastCalledWith('action.invoke', expect.objectContaining({
        input: expect.objectContaining({ returnedReviewHead: head, returnedReview: { reviewId, roundOrdinal: 1, pullRequestUrl: url } }),
    }), expect.objectContaining({ expectedAccountId: lifetime.scope.accountId }));
    await expect(read(2)).resolves.toEqual({ errorCode: 'task_subject_not_found' });
});

it.each([
    { origin: { v: 1, originReview: { reviewId, findingIds: ['finding-1'] } }, relation: 'origin' },
    { origin: undefined, relation: undefined },
])('checks the origin after an addressed Review refusal ($relation)', async ({ origin, relation }) => {
    const value = todo({ handoff: {
        prRef: { url: 'https://github.com/acme/repo/pull/17', headSha: 'a'.repeat(40) },
        kind: 'leave_in_review', taskId: task.taskId, attempt: { sessionId: 'worker-session' },
    } });
    setup({ todo: value, detailError: 'review_not_found', origin });
    const { readTaskForReview } = await import('./readTaskForReview');

    await expect(readTaskForReview({ lifetime, task, reviewId, roundOrdinal: 1, signal: new AbortController().signal }))
        .resolves.toEqual(relation === undefined ? { errorCode: 'review_not_found' } : { todo: value, relation });
});

it('returns task_subject_not_found when an unstarted Task has no relation', async () => {
    const value = todo();
    setup({ todo: value });
    const { readTaskForReview } = await import('./readTaskForReview');

    await expect(readTaskForReview({ lifetime, task, reviewId, signal: new AbortController().signal }))
        .resolves.toEqual({ errorCode: 'task_subject_not_found' });
});

it('passes through a source unavailable reason for the existing retry path', async () => {
    const value = todo({ handoff: {
        prRef: { url: 'https://github.com/acme/repo/pull/17' }, kind: 'leave_in_review', taskId: task.taskId,
        attempt: { sessionId: 'worker-session' },
    } });
    setup({ todo: value, resolveError: 'triage_source_unavailable', originError: 'triage_source_unavailable' });
    const { readTaskForReview } = await import('./readTaskForReview');

    await expect(readTaskForReview({ lifetime, task, reviewId, signal: new AbortController().signal }))
        .resolves.toEqual({ errorCode: 'triage_source_unavailable' });
});

it.each([
    { options: { resolveUnavailable: true }, expected: 'sourceUnavailable' },
    { options: { detailUnavailable: true }, expected: 'unavailable' },
])('passes the source refusal $expected to correction and retry', async ({ options, expected }) => {
    setup({ ...options, todo: todo({ handoff: {
        prRef: { url: 'https://github.com/acme/repo/pull/17' }, kind: 'leave_in_review', taskId: task.taskId,
        attempt: { sessionId: 'worker-session' },
    } }) });
    const { readTaskForReview } = await import('./readTaskForReview');
    await expect(readTaskForReview({ lifetime, task, reviewId, signal: new AbortController().signal }))
        .resolves.toEqual({ errorCode: expected });
});
