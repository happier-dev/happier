import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import { t } from '@/text';

const boundary = vi.hoisted(() => ({ machine: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// The computer that reads the pull request answers over its own transport.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: boundary.machine }));

import { useSessionGoalConditionLines } from './useSessionGoalConditionLines';

let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { await standardCleanup(); await dispose?.(); dispose = undefined; });

const reviewId = 'payments-review';
const round = { reviewId, roundOrdinal: 1 };
const reviewed = { id: 'reviewed', name: 'Reviewed', kind: 'qualitative', words: 'The Review is clear.', mustStay: true,
    proof: 'independent', source: { kind: 'review', round } } as const;
const goalAt = (revision: string): SessionWorkStateItem => ({
    id: 'goal', kind: 'goal', origin: 'happier', status: 'active', title: 'Ship checkout', updatedAt: 1, revision, conditions: [reviewed],
    // What an earlier check was told. It never settles the line by itself.
    conditionAnswers: [{ conditionId: reviewed.id, revision, verdict: 'met', evidence: [{ kind: 'review', round }],
        invocation: { runId: 'run', invocationRecordId: 'check', invocationAttempt: '0' },
        condition: { kind: 'qualitative', name: reviewed.name, words: reviewed.words } }],
});

it('says what the named Review says to whoever looks, again after the Goal changed, and why when it can\'t be read', async () => {
    const source = { kind: 'pullRequest', locator: { providerId: 'github', repository: 'acme/repo', number: 7 } };
    const comparisonId = 'a'.repeat(64), head = 'c'.repeat(40);
    const body = JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [],
        reviewedHead: head, comparisonId, comparisonCapture: { target: { kind: 'machine', machineId: 'machine' }, input: { cwd: '/repo', comparisonId, source } } }] });
    const contentArtifact = { id: reviewId, ownerAccountId: 'viewer', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent({ kind: 'review.v1', title: 'Payments', reviewId, v: 1 }),
        body: encodePlainArtifactStoredContent({ body }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    let refused = false, changesRequested = false;
    const readers: (string | null)[] = [];
    const served = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://goal-review.test', accountId: 'viewer', accountMode: 'plain' }],
        route: request => {
            if (request.path !== '/v1/reviews/get') return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, { method: request.method }) ?? undefined;
            readers.push(request.accountId);
            if (refused) return Response.json({ error: 'review_not_found' }, { status: 404 });
            return Response.json({ contentArtifact, roundFacts: { roundOrdinal: 1, requiredRepliesSettled: true, changesRequested, hasOpenFinding: false },
                review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct', state: 'completed',
                    currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 } },
                human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you',
                    requestedVerdict: false, pendingDecisions: false, needsYou: false, canSubmitVerdict: false } } });
        } });
    dispose = served.dispose;
    boundary.machine.mockImplementation(async (request: { method: string }) => {
        if (request.method !== RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE) throw new Error(`unexpected_machine_effect:${request.method}`);
        return { success: true, observation: { kind: 'pullRequestHead', locator: source.locator, headOid: head } };
    });
    const address = { serverId: served.homes.home!.id, viewerAccountId: 'viewer' };
    const hook = await renderHook((props: Parameters<typeof useSessionGoalConditionLines>[0]) => useSessionGoalConditionLines(props),
        { initialProps: { ...address, goal: goalAt('r1') } });
    const line = () => hook.getCurrent().items[0]!;
    await vi.waitFor(() => expect(line()).not.toHaveProperty('open'));
    expect(line().state).toEqual({ kind: 'met', label: t('goalControl.conditions.met') });

    // The same Goal isn't asked about again; a changed one is.
    await hook.rerender({ ...address, goal: goalAt('r1') });
    changesRequested = true;
    await hook.rerender({ ...address, goal: goalAt('r2') });
    await vi.waitFor(() => expect(line().state).toEqual({ kind: 'notMet', label: t('goalControl.conditions.notMet') }));

    refused = true;
    await hook.rerender({ ...address, goal: goalAt('r3') });
    await vi.waitFor(() => expect(line()).toMatchObject({ open: 'missing', stuck: true,
        state: { kind: 'notKnown', label: t('goalControl.conditions.notKnown'), detail: t('artifacts.notFoundReason') } }));
    expect(readers).toEqual(['viewer', 'viewer', 'viewer']);
    await act(async () => { await hook.unmount(); });
});
