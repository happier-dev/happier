import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';

import { act, createDeferred, standardCleanup } from '@/dev/testkit';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit }
    from '@/components/sessions/files/views/sessionFilesViewTestkit';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { notifyExecutionRunActivity } from '@/sync/runtime/executionRuns/executionRunActivityBus';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
const { ReviewDetailHost } = await import('./ReviewDetailHost');
await import('@/components/tools/renderers/workflow/AskUserQuestionView');
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); fixture = undefined; });

it('answers a pending structured question on the exact Review Run before findings exist', async () => {
    const reviewId = 'waiting-review';
    const runId = 'waiting-run';
    const requestId = 'native-request';
    const machineId = 'review-machine';
    const runtimeReply = ExecutionRunGetResponseSchema.parse({
        run: { runId, callId: 'call', sidechainId: 'side', intent: 'review',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default',
            retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming', status: 'running', startedAtMs: 1 },
        // Same pending Get shape as the signed native replay. No reviewFindings exist yet.
        questionOffers: [{ requestId, questions: [{ id: 'path', prompt: 'Which path should the worker take?',
            type: 'singleChoice', required: true, allowCustom: true,
            choices: [{ id: 'choice-1', label: 'Direct' }, { id: 'choice-2', label: 'Scenic' }] }] }],
    });
    let pending = true;
    const offerDelivery = createDeferred<void>();
    fixture = await createSessionFilesViewFixture({
        serverUrl: 'https://review-native-question.test', machineId,
        settings: { actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'execution.run.permission.respond': ['ui'] } } },
        rpc: request => {
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
            if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) {
                return pending ? offerDelivery.promise.then(() => runtimeReply) : { run: { ...runtimeReply.run, status: 'succeeded' } };
            }
            if (request.method === RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND) {
                pending = false;
                return { ok: true };
            }
            return undefined;
        },
        request: async url => new URL(String(url)).pathname === '/v1/reviews/comments'
            ? Response.json({ items: [], cursor: null }) : Response.json({}, { status: 404 }),
    });
    const artifact = {
        id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Review waiting for input',
        isDecrypted: true, header: { kind: 'review.v1', v: 1, reviewId, title: 'Review waiting for input' },
        body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'running', startedAt: 1, finishedAt: null,
            reviewerIds: ['first'], runs: [{ kind: 'execution', machineId, runId }] }] }),
        ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1,
        seq: 1, createdAt: 1, updatedAt: 1,
    } satisfies DecryptedArtifact;
    fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
    const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
    try {
        const gets = () => fixture!.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET);
        await vi.waitFor(() => expect(gets()).toContainEqual(expect.objectContaining({
            targetId: machineId, payload: expect.objectContaining({ runId, includeStructured: true }),
        })));
        await act(async () => offerDelivery.resolve());
        expect(screen.findByTestId('user-action-prompt-card'), 'structured Get mounts a question before findings exist').not.toBeNull();
        expect(screen.getTextContent()).toContain('Which path should the worker take?');
        await screen.pressByTestIdAsync('ask-user-question.option:0:1');
        await screen.pressByTestIdAsync('ask-user-question.submit');
        await vi.waitFor(() => expect(fixture!.requests.filter(request => request.method === RPC_METHODS.DAEMON_EXECUTION_RUN_PERMISSION_RESPOND))
            .toMatchObject([{ targetId: machineId, payload: { runId, requestId, answers: { path: ['choice-2'] } } }]));
        const readsBeforePush = gets().length;
        await act(async () => notifyExecutionRunActivity({ serverId: fixture!.scope.serverId, machineId }, { runId }));
        await vi.waitFor(() => {
            expect(gets().length).toBeGreaterThan(readsBeforePush);
            expect(screen.findByTestId('user-action-prompt-card')).toBeNull();
        });
    } finally { await screen.unmount(); }
});
