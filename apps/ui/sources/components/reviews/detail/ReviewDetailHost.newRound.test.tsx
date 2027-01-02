import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { EXECUTION_RUN_ACTION_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExecutionRunActionRequestSchema, ExecutionRunActionResponseSchema, type ExecutionRunActionRequest } from '@happier-dev/protocol/execution/runs/index';
import { ExecutionRunGetRequestSchema, ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ReviewArtifactBodyV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewNativeNewRoundResultV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { act, createDeferred, standardCleanup } from '@/dev/testkit';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ReviewDetailViewProps } from './ReviewDetailView';

installSessionFilesViewBoundaries({ platformOS: 'web' });
const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
const modal = createModalModuleMock({ renderCustomModals: true });
vi.doMock('@/modal', () => modal.module);
await prepareSessionFilesViewTestkit();

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => {
    modal.spies.hideAll();
    standardCleanup();
    await fixture?.dispose();
    fixture = undefined;
});

it('closes the Document Review start dialog when the running round arrives before the reply', async () => {
    const reviewId = 'letter-review';
    const documentId = 'letter';
    const sessionId = 'review-session';
    const session = createSessionFixture({
        id: sessionId, active: true, metadata: { path: '/workspace', host: 'tester.local', machineId: 'm1' },
    });
    const firstRunId = 'round-one';
    const secondRunId = 'round-two';
    const subject = { kind: 'document' as const, artifactId: documentId, bodyVersion: 2 };
    const nextSubject = { ...subject, bodyVersion: 3 };
    const reply = createDeferred<void>();
    const starts: ExecutionRunActionRequest[] = [];

    fixture = await createSessionFilesViewFixture({
        serverUrl: 'https://document-review-round.test',
        sessionId,
        settings: {
            featureToggles: { 'execution.runs': true },
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { [EXECUTION_RUN_ACTION_ACTION_ID_V1]: ['ui'] } },
        },
        request: createSessionReadBatchFetchBoundary(async url => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
            if (path === `/v2/sessions/${sessionId}`) return Response.json(createPlainSessionByIdResponseFixture(session));
            if (path === `/v1/sessions/${sessionId}/turns`) return Response.json({ v: 1, sessionId, updatedAt: 1, turns: [] });
            return Response.json({}, { status: 404 });
        }),
        rpc: request => {
            if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
            if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) {
                const { runId } = ExecutionRunGetRequestSchema.parse(request.payload);
                return { run: ExecutionRunPublicStateSchema.parse({
                    runId, callId: `${runId}-call`, sidechainId: `${runId}-sidechain`, intent: 'review',
                    backendTarget: { kind: 'configuredAcpBackend', backendId: 'letter-reviewer' },
                    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming',
                    status: runId === firstRunId ? 'succeeded' : 'running', startedAtMs: 1,
                }) };
            }
            if (request.method !== SESSION_RPC_METHODS.EXECUTION_RUN_ACTION) return undefined;
            starts.push(ExecutionRunActionRequestSchema.parse(request.payload));
            return reply.promise.then(() => ExecutionRunActionResponseSchema.parse({
                ok: true, result: ReviewNativeNewRoundResultV1Schema.parse({
                    runId: secondRunId, callId: 'round-two-call', sidechainId: 'round-two-sidechain',
                    reviewRound: { reviewId, roundOrdinal: 2 },
                }),
            }));
        },
    });
    const { scope } = fixture;
    const firstRound = {
        ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, subject,
        reviewerIds: ['reviewer'],
        runs: [{ kind: 'execution', machineId: scope.machineId, sessionId, runId: firstRunId }],
    };
    const artifact: DecryptedArtifact = {
        id: reviewId, sourceServerId: scope.serverId, title: 'Letter review', isDecrypted: true,
        header: { kind: 'review.v1', v: 1, reviewId, title: 'Letter review' },
        body: JSON.stringify(ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: [firstRound] })),
        ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1,
        seq: 1, createdAt: 1, updatedAt: 2,
    };
    fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
    fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
        ...artifact, id: documentId, title: 'Letter', header: { kind: 'markdown', title: 'Letter' },
        body: '# Latest letter', bodyVersion: nextSubject.bodyVersion,
    }, 'alice'));
    const { ReviewDetailHost } = await import('./ReviewDetailHost');
    const { ReviewDetailView } = await import('./ReviewDetailView');
    const { ModalProvider } = modal.module;
    const page = (record: DecryptedArtifact) => (
        <ModalProvider><ReviewDetailHost artifact={record} bodyState="ready" onRetry={() => {}} /></ModalProvider>
    );
    const screen = await fixture.render(page(artifact));
    try {
        const newRound = () => {
            const menu: ReviewDetailViewProps['menu'] = screen.findByType(ReviewDetailView).props.menu;
            return menu.find(item => item.id === 'new-round');
        };
        await vi.waitFor(() => expect(newRound()).toBeDefined());
        await act(async () => { newRound()?.onSelect(); });
        await vi.waitFor(() => expect(screen.findByTestId('review-new-round:start')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('review-new-round:start');
        await vi.waitFor(() => expect(starts, screen.getTextContent()).toEqual([
            expect.objectContaining({ runId: firstRunId, actionId: REVIEW_NEW_ROUND_ACTION_ID_V1,
                input: expect.objectContaining({ subject: nextSubject }) }),
        ]));
        const firstEmissionAfterStart = fixture.emissions.length;

        const running: DecryptedArtifact = {
            ...artifact, bodyVersion: 2, seq: 2, updatedAt: 3,
            body: JSON.stringify(ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: [firstRound, {
                ...firstRound, ordinal: 2, state: 'running', startedAt: 3, finishedAt: null, subject: nextSubject,
                runs: [{ ...firstRound.runs[0], runId: secondRunId }],
            }] })),
        };
        fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(running, 'alice'));
        await screen.update(fixture.wrap(page(running)));
        expect(screen.findByType(ReviewDetailView).props.selectedRound).toBe(2);

        await act(async () => { reply.resolve(); });
        await vi.waitFor(() => {
            expect(screen.findByTestId('review-new-round:failure') !== null, screen.getTextContent()).toBe(false);
            expect(screen.findByTestId('review-new-round:start')).toBeNull();
        });
        expect(fixture.emissions.slice(firstEmissionAfterStart).map(({ event }) => event)).not.toContain(SOCKET_RPC_EVENTS.CANCEL);
        expect(starts).toHaveLength(1);
    } finally {
        reply.resolve();
        await screen.unmount();
    }
});
