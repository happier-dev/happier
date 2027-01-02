import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeExecutionRunWorkerUpdateHeadlineV1, composeExecutionRunWorkerUpdateV1, composeWorkflowRunWorkerUpdateHeadlineV1, type WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { projectSessionRuntimeIssueMetadataV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { projectTeamCredentialRuntimeIssueForSharedSessionV1, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { ChangeDeliveryMuteRequestV1Schema, followDeliveryMuteScopeKeyV1, type FollowDeliveryMuteScopeV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { composeWorkflowRunWorkerUpdateV1 } from '@happier-dev/protocol/workflows/composeWorkflowRunWorkerUpdateV1';

import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionMessagesFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { renderScreen, type RenderScreenResult } from '@/dev/testkit/render/renderScreen';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storage';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { presentExecutionRunFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { SessionWorkSourcesProvider, type SessionWorkSources } from './sessionWorkSources';
import { WorkerUpdateCard } from './WorkerUpdateCard';
import type { Message } from '@happier-dev/session-core/messages';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { TranscriptEventRow } from '@/components/sessions/transcript/events/TranscriptEventRow';

// External enriched-markdown animation SDK: these cards use plain, still text.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (input: { text: string; startOffset: number }) => [{ ...input, animated: false }],
}));
const sessionRpcTransport = vi.hoisted(() => vi.fn(async (
    _params: Parameters<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc')['sessionRpcWithServerScope']>[0],
) => undefined));
// Permission custody stays real; only the server socket transport is replaced.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', async (importOriginal) => {
    const { installServerScopedSessionRpcModuleMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return installServerScopedSessionRpcModuleMock({
        sessionRpcWithServerScope: async <R,>(params: Parameters<typeof sessionRpcTransport>[0]): Promise<R> => {
            if (params.method !== RPC_METHODS.SESSION_PERMISSION_RESPOND) throw new Error('Unexpected request in worker card fixture');
            await sessionRpcTransport(params);
            // This external RPC's acknowledgement has no payload; R is chosen by its caller.
            return undefined as R;
        },
    })(importOriginal);
});

const initialState = storage.getState();
let screen: RenderScreenResult | null = null;
let home: Awaited<ReturnType<typeof serveSessionActionHome>>;
const mutePath = '/v2/sessions/lead/delivery-mutes';
let mutedScopes: Map<string, FollowDeliveryMuteScopeV1>;
let readMutes: () => Response | Promise<Response>;
const muteRequests = () => home.requests.filter(request => request.path === mutePath)
    .map(({ method, accountId, body }) => ({ method, accountId, body }));
const workerMachine = { ...createPlainMachineRowFixture({ id: 'machine-1', accountId: 'session-account' }), installationId: 'machine-1-installation' };
beforeEach(async () => {
    mutedScopes = new Map();
    readMutes = () => Response.json({ scopes: [...mutedScopes.values()] });
    home = await serveSessionActionHome({
        homes: [{ key: 'session', serverUrl: 'https://session-actions.test', accountId: 'session-account', currentAccount: true }],
        route: request => {
            // Answering a worker's request reads that Session, and the Machine it runs on, from the Home first.
            const worker = storage.getState().sessions[request.path.replace('/v2/sessions/', '')];
            if (request.method === 'GET' && worker) return Response.json(createPlainSessionByIdResponseFixture(worker));
            if (request.path === '/v1/machines') return Response.json([workerMachine]);
            if (request.path === '/v1/machines/machine-1') return Response.json({ machine: workerMachine });
            if (request.path !== mutePath) return undefined;
            if (request.method === 'GET') return readMutes();
            if (request.method === 'PUT' || request.method === 'DELETE') {
                const { scope } = ChangeDeliveryMuteRequestV1Schema.parse(request.body);
                const key = followDeliveryMuteScopeKeyV1(scope);
                if (request.method === 'PUT') {
                    const changed = !mutedScopes.has(key);
                    mutedScopes.set(key, scope);
                    return Response.json({ changed, disposition: 'muted' });
                }
                return Response.json({ changed: mutedScopes.delete(key), disposition: 'unmuted' });
            }
            return undefined;
        },
    });
});
afterEach(async () => {
    await screen?.unmount();
    screen = null;
    await home.dispose();
    act(() => storage.setState(initialState));
    sessionRpcTransport.mockClear();
});

async function renderCard(update: WorkerUpdateV1, serverId: string, navigate: (href: string) => void = () => {}) {
    const source = createTestSessionTranscriptSource({ sessionId: 'lead', serverId, navigate, messages: [workerMessage('update', update)] });
    screen = await renderWithSessionTranscriptSource(<WorkerUpdateCard update={update} messageId="update" serverId={serverId} at={Date.now() - 3 * 60_000} />, source);
    return screen;
}

type WorkerMessage = Extract<Message, { kind: 'agent-event' }>;
function workerMessage(id: string, update: WorkerUpdateV1): WorkerMessage {
    return { kind: 'agent-event', id, localId: id, createdAt: 1, event: { type: 'worker-update', update } };
}

describe('WorkerUpdateCard states (lab cards-T1/T2)', () => {
    it('shows the stopped state once and preserves a stopped Run’s actual output', async () => {
        const update = (result: string) => composeExecutionRunWorkerUpdateV1({
            runId: 'stopped-child', sessionId: 'lead', status: 'cancelled', canInspect: true, result,
        });
        const card = await renderCard(update('Cancelled'), getActiveServerSnapshot().serverId);
        expect(card.getTextContent()).toContain(t('sessionWork.workerUpdate.state.stopped'));
        expect(card.findAllHostsByTestId('worker-update-result')).toHaveLength(0);
        await card.unmount();
        const withOutput = await renderCard(update('The first check passed.'), getActiveServerSnapshot().serverId);
        expect(withOutput.getTextContent()).toContain('The first check passed.');
    });
    it('renders stored Run and Session quiet reports with person-facing durations and keeps the legacy result', async () => {
        const { serverId } = home;
        const legacyResult = 'No material progress for 300 seconds.';
        const reports = [
            { workerKind: 'execution_run', quietV1: { elapsedMs: 300_000 } },
            { workerKind: 'session', quietV1: { elapsedMs: 300_000, command: { name: 'npm test', elapsedMs: 720_000 } } },
            { workerKind: 'session' },
        ] as const;
        const messages = reports.map((report, index) => {
            const id = `quiet-${index}`;
            const normalized = normalizeRawMessage(id, null, 1, {
                role: 'agent', content: { type: 'event', id, data: { type: 'worker-update', update: {
                    v: 1, workerId: id, ownerState: 'running', wake: 'quiet',
                    headline: report.workerKind === 'execution_run' ? composeExecutionRunWorkerUpdateHeadlineV1('running') : 'Helper is quiet',
                    result: legacyResult, canInspect: false, ...report,
                } } },
            });
            if (normalized?.role !== 'event' || normalized.content.type !== 'worker-update') {
                throw new Error('Stored quiet report did not load as a worker update');
            }
            return workerMessage(id, normalized.content.update);
        });
        const source = createTestSessionTranscriptSource({ sessionId: 'lead', serverId, messages });
        const sources = { sessionId: 'lead', serverId, agentActivity: {
            readExecutionRunEntry: (runId: string) => runId === 'quiet-0' ? { title: t('runPage.intentTitles.delegate') } : null,
        } } as unknown as SessionWorkSources;
        screen = await renderWithSessionTranscriptSource(<SessionWorkSourcesProvider value={sources}>
            {messages.map(({ id, event }) => event.type === 'worker-update' && (
                <WorkerUpdateCard key={id} update={event.update} messageId={id} serverId={serverId} at={1} />
            ))}
        </SessionWorkSourcesProvider>, source);
        const copy = screen.getTextContent();
        expect(copy).toContain(legacyResult);
        expect(copy).toContain('Delegated task');
        expect(copy).toContain('Running');
        expect(copy).toContain('Quiet for 5 minutes. It keeps working.');
        expect(copy).toContain('Quiet for 5 minutes. “npm test” has been running for 12 minutes.');
        expect(copy.split(legacyResult)).toHaveLength(2);
    });


    it('shows the retained outcome on an old quiet notice after the Run was handed over', async () => {
        const { serverId } = home;
        const sessionId = '77e30d33-0f75-4e76-b3bc-70bae6381386';
        const runId = 'run_ba8a23b2-c08e-43de-9541-7386ce1a4f76';
        const update: WorkerUpdateV1 = {
            v: 1, wake: 'quiet', headline: 'Background run is quiet',
            result: 'No material progress for 600 seconds.', quietV1: { elapsedMs: 600_000 },
            transcriptPointer: { kind: 'execution_run', sessionId, runId },
            canInspect: true, workerKind: 'execution_run', workerId: runId, ownerState: 'running',
        };
        const source = createTestSessionTranscriptSource({
            sessionId, serverId, messages: [workerMessage('13ghoyp12xh', update)],
        });
        const sources = {
            sessionId, serverId, agentActivity: {
                readExecutionRunEntry: (id: string) => id !== runId ? null : {
                    id: `execution_run:${runId}`, kind: 'execution_run', status: 'succeeded', isActive: false,
                    title: 'Check gift voucher prices', runId, attentionKinds: [], endedAtMs: 1798802225829,
                },
            },
        } as unknown as SessionWorkSources;
        screen = await renderWithSessionTranscriptSource(<SessionWorkSourcesProvider value={sources}>
            <WorkerUpdateCard update={update} messageId="13ghoyp12xh" serverId={serverId} at={1798800980750} />
        </SessionWorkSourcesProvider>, source);
        expect(screen.findHostByTestId('worker-update-state')?.props.children).toBe('finished');
        expect(screen.getTextContent()).not.toContain('It keeps working');
    });

    it.each([
        { id: 'finished-step', latestTurnStatus: 'completed', active: false, outcome: 'finished' },
        { id: 'failed-step', latestTurnStatus: 'failed', active: false, outcome: 'failed' },
        { id: 'stopped-step', latestTurnStatus: 'cancelled', active: false, outcome: 'stopped' },
        { id: 'running-step', latestTurnStatus: 'in_progress', active: true },
        { id: 'resting-step', latestTurnStatus: null, active: false },
    ] as const)('shows how the helper $id stands when an old quiet notice is reopened', async (entry) => {
        const { serverId } = home;
        const now = Date.now();
        const worker = createSessionFixture({
            id: entry.id, serverId, encryptionMode: 'plain', active: entry.active, activeAt: now,
            latestTurnStatus: entry.latestTurnStatus, latestTurnStatusObservedAt: now,
            metadata: { path: '/work', host: 'runner', ...(entry.id === 'stopped-step' ? { lifecycleState: 'stopped' } : {}) },
        });
        act(() => storage.setState({
            sessionListRowsByServerId: { [serverId]: { [worker.id]: buildSessionListRenderableFromSession(worker) } },
        }));

        const card = await renderCard({
            v: 1, workerKind: 'session', workerId: worker.id, ownerState: 'running', wake: 'quiet',
            headline: 'Helper is quiet', quietV1: { elapsedMs: 600_000 }, canInspect: true,
            transcriptPointer: { kind: 'session', sessionId: worker.id },
        }, serverId);
        const quietLine = 'Quiet for 10 minutes. It keeps working.';
        if ('outcome' in entry && entry.outcome) {
            expect(card.findHostByTestId('worker-update-state')?.props.children)
                .toBe(t(`sessionWork.workerUpdate.state.${entry.outcome}`));
            expect(card.getTextContent()).not.toContain(quietLine);
        } else {
            expect(card.getTextContent()).toContain(quietLine);
        }
    });

    async function renderMuteCards(workerIds: readonly string[], canMute = true) {
        const { serverId } = home;
        act(() => storage.getState().applySessions([createSessionFixture({ id: 'lead', serverId, active: true })]));
        screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="lead" serverId={serverId}>
            {workerIds.map((workerId, index) => <WorkerUpdateCard key={index} serverId={serverId}
                messageId={canMute ? `report-${index}` : undefined} at={1} update={{
                    v: 1, workerKind: 'session', workerId, ownerState: 'settled',
                    wake: 'finished', headline: 'Worker finished', canInspect: false,
                }} />)}
        </AppSessionTranscriptSourceProvider>);
        return screen;
    }

    it('restores a worker mute on reopen and shares one read and the Undo across three reports', async () => {
        const accountId = 'session-account';
        const body = { scope: { kind: 'sender_session', sessionId: 'worker' } };
        const historical = await renderMuteCards(['worker'], false);
        expect(historical.findAllHostsByTestId('worker-update-mute')).toHaveLength(0);
        expect(muteRequests()).toEqual([]);
        await historical.unmount();

        const card = await renderMuteCards(['worker', 'worker']);
        await card.pressByTestIdAsync('worker-update-mute');
        await vi.waitFor(() => expect(card.findAllHostsByTestId('worker-update-muted')).toHaveLength(2));
        await card.unmount();

        const reopened = await renderMuteCards(['worker', 'worker', 'other-worker']);
        await vi.waitFor(() => expect(reopened.findAllHostsByTestId('worker-update-muted')).toHaveLength(2));
        expect(reopened.findAllHostsByTestId('worker-update-mute')).toHaveLength(1);
        // Both Undo controls refer to the same worker, so pressing either updates both reports.
        await reopened.pressByTestIdAsync('worker-update-unmute');
        await vi.waitFor(() => expect(reopened.findAllHostsByTestId('worker-update-mute')).toHaveLength(3));
        expect(muteRequests()).toEqual([
            { method: 'GET', accountId, body: undefined },
            { method: 'PUT', accountId, body },
            { method: 'GET', accountId, body: undefined },
            { method: 'DELETE', accountId, body },
        ]);
    });

    it('keeps Mute usable when an older Home lacks the list Action', async () => {
        readMutes = () => new Response(null, { status: 404 });
        const card = await renderMuteCards(['worker']);
        await vi.waitFor(() => expect(muteRequests()).toEqual([
            { method: 'GET', accountId: 'session-account', body: undefined },
        ]));
        expect(card.findAllHostsByTestId('worker-update-muted')).toHaveLength(0);
        expect(card.getTextContent()).not.toContain(t('sessionWork.workerUpdate.muteFailed'));
        await card.pressByTestIdAsync('worker-update-mute');
        await vi.waitFor(() => expect(card.findByTestId('worker-update-muted')).not.toBeNull());
    });

    it('keeps a successful Mute when an older list response arrives afterward', async () => {
        const staleRead = createDeferred<Response>();
        readMutes = () => staleRead.promise;
        try {
            const card = await renderMuteCards(['other-worker', 'worker']);
            await vi.waitFor(() => expect(muteRequests().map(request => request.method)).toEqual(['GET']));
            await card.pressByTestIdAsync('worker-update-mute');
            await vi.waitFor(() => expect(card.findAllHostsByTestId('worker-update-muted')).toHaveLength(1));
            await act(async () => {
                staleRead.resolve(Response.json({ scopes: [{ kind: 'sender_session', sessionId: 'other-worker' }] }));
            });
            await vi.waitFor(() => expect(card.findAllHostsByTestId('worker-update-unmute')).toHaveLength(2));
        } finally {
            staleRead.resolve(Response.json({ scopes: [] }));
        }
    });

    it.each([
        { state: 'interrupted', code: 'connected_service_run_materialization_blocked' },
        { state: 'failed', code: 'connected_service_run_materialization_blocked' },
        { state: 'failed', code: 'plugin_action_execution_placement_unavailable' },
    ] as const)(
        'presents a $state Workflow refusal ($code) while retaining the Agent text', async ({ state, code }) => {
            const update = composeWorkflowRunWorkerUpdateV1({
                run: createWorkflowRunSummaryFixture({ state, attentionRequired: false }),
                failure: { recordId: 'failed-step', reason: { code } },
            });
            expect(update?.result).toBe(code);
            if (!update) throw new Error('Expected a failed Workflow worker update');
            const card = await renderCard(update, getActiveServerSnapshot().serverId);
            expect(card.findByTestId('worker-update-issue')).not.toBeNull();
            if (code === 'connected_service_run_materialization_blocked') {
                expect(card.getTextContent()).toContain(t('workflows.problem.preExecution.connectedAccountPreparationBlocked'));
            }
            expect(card.getTextContent()).not.toContain(code);
            await card.pressByTestIdAsync('worker-update-details-toggle');
            expect(card.getTextContent()).toContain(code);
        },
    );

    it('shows a finished Workflow’s returned title and version in an openable row', async () => {
        const artifactId = 'returned-page-address';
        const finalResult = {
            kind: 'happier.workflow-final-result.v1',
            result: { kind: 'text', value: `Finished\nReturned cedar, version 2 (Artifact ${artifactId})` },
            producerInvocation: { recordId: 'return-page' },
            report: { summary: 'Finished', deliverables: [{ kind: 'artifact', artifactId, bodyVersion: 2, title: 'Returned cedar' }] },
        } as const;
        const update = composeWorkflowRunWorkerUpdateV1({
            run: createWorkflowRunSummaryFixture({ state: 'succeeded', attentionRequired: false }),
            finalResult: { ...finalResult, report: { ...finalResult.report, deliverables: [...finalResult.report.deliverables] } },
        });
        if (!update) throw new Error('Expected a finished Workflow worker update');
        const { serverId } = getActiveServerSnapshot();
        const navigate = vi.fn();
        const card = await renderCard(update, serverId, navigate);
        expect(card.getTextContent()).toContain('Returned cedar');
        expect(card.getTextContent()).toContain(t('artifacts.browser.history.version', { n: 2 }));
        expect(card.getTextContent()).not.toContain(artifactId);
        await card.pressByTestIdAsync('worker-deliverable:0');
        expect(navigate).toHaveBeenCalledWith(`/artifacts/${artifactId}?serverId=${encodeURIComponent(serverId)}&bodyVersion=2`);
    });

    it.each([
        ['artifact_action_failed', 'sessionWork.cameBack.notKept.notListed'],
        ['artifact_owner_mismatch', 'sessionWork.cameBack.notKept.notYours'],
    ] as const)('opens a finished Workflow’s page with a return warning (%s)', async (code, messageKey) => {
        const artifactId = 'returned-page-address';
        const finalResult = {
            kind: 'happier.workflow-final-result.v1',
            result: { kind: 'text', value: `Finished\nReturned cedar, version 2 (Artifact ${artifactId}): It couldn’t be added to the results.` },
            producerInvocation: { recordId: 'return-page' },
            report: { summary: 'Finished', deliverables: [{ kind: 'artifact', artifactId, bodyVersion: 2, title: 'Returned cedar', notKept: { code } }] },
        } as const;
        const update = composeWorkflowRunWorkerUpdateV1({
            run: createWorkflowRunSummaryFixture({ state: 'succeeded', attentionRequired: false }),
            finalResult: { ...finalResult, report: { ...finalResult.report, deliverables: [...finalResult.report.deliverables] } },
        });
        if (!update) throw new Error('Expected a finished Workflow worker update');
        const { serverId } = getActiveServerSnapshot();
        const navigate = vi.fn();
        const card = await renderCard(update, serverId, navigate);
        expect(card.findByTestId('worker-deliverable:0:problem')?.props.children).toBe(t(messageKey));
        expect(card.getTextContent()).toContain('Returned cedar');
        expect(card.getTextContent()).not.toContain(artifactId);
        await card.pressByTestIdAsync('worker-deliverable:0');
        expect(navigate).toHaveBeenCalledWith(`/artifacts/${artifactId}?serverId=${encodeURIComponent(serverId)}&bodyVersion=2`);
    });

    it('says why the Home refused to start a Workflow step, with the bare code only under Details', async () => {
        const code = 'home_refused_session_request';
        const update = composeWorkflowRunWorkerUpdateV1({
            run: createWorkflowRunSummaryFixture({ state: 'failed', attentionRequired: false }),
            failure: { recordId: 'refused-step', reason: { code, runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                code, source: 'unknown', occurredAt: 1000,
                failureCause: { phase: 'client_start', failureReason: 'unknown', code, httpStatus: 400 } } } },
        });
        if (!update) throw new Error('Expected a failed Workflow worker update');
        const card = await renderCard(update, getActiveServerSnapshot().serverId);
        expect(card.getTextContent()).toContain(t('session.startFailure.cause.home_refused_session_request'));
        expect(card.getTextContent()).not.toContain(code);
        await card.pressByTestIdAsync('worker-update-details-toggle');
        expect(card.getTextContent()).toContain(code);
    });

    it.each([1_800_000_000_000, null])('shows the carried failure and only a provider-reported reset (%s)', async resetAtMs => {
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'execution_run', workerId: 'failed-child', ownerState: 'failed',
            wake: 'needs_you', headline: 'Background run failed', canInspect: true,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
                occurredAt: 1000, usageLimit: { v: 1, resetAtMs,
                    retryAfterMs: null, quotaScope: 'provider', recoverability: 'wait' } } };
        const card = await renderCard(update, getActiveServerSnapshot().serverId);
        // A usage limit is said as the limit itself.
        expect(card.getTextContent()).toContain(t('session.usageLimitRecovery.banner.title'));
        expect(card.getTextContent()).toContain(t('sessionWork.workerUpdate.state.failed'));
        expect(card.findAllHostsByTestId('worker-update-reset')).toHaveLength(resetAtMs === null ? 0 : 1);
        if (resetAtMs !== null) expect(card.getTextContent()).toContain(t('usage.board.plans.capacityResets', { time: formatMoment(resetAtMs, Date.now()) }));
    });
    it('says a Run worker refused its model without Session restart advice', async () => {
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'execution_run', workerId: 'refused-model', ownerState: 'failed',
            wake: 'needs_you', headline: 'Background run failed', canInspect: false,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'session_model_transition_unsupported',
                source: 'agent_session_error', occurredAt: 1000, sanitizedPreview: 'Provider session failed' } };
        const card = await renderCard(update, getActiveServerSnapshot().serverId);
        expect(card.getTextContent()).toContain(t('session.modelTransitionFailure.withoutRestart.chooseAnotherModel'));
        expect(card.getTextContent()).not.toContain(t('session.modelTransitionFailure.title'));
    });
    it.each(['studio/none is not a valid model ID', undefined])(
        'leads a failed Run with the reason it carries (%s), else with the refusal and its status, codes only under Details', async reason => {
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'execution_run', workerId: 'refused-model-id', ownerState: 'failed',
            wake: 'needs_you', headline: 'Background run failed', canInspect: true,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'opencode_provider_session_error',
                source: 'agent_session_error', occurredAt: 1000, failureCause: { phase: 'turn', failureReason: 'unknown',
                    providerErrorCode: 'provider.invalid-request', httpStatus: 400, ...(reason ? { providerErrorMessage: reason } : {}) } } };
        const card = await renderCard(update, getActiveServerSnapshot().serverId);
        const issue = card.findByTestId('worker-update-issue');
        expect(issue?.props.children).toBe(reason ?? t('session.runtimeFailure.providerRefusedStatus', { status: 400 }));
        expect(card.getTextContent()).not.toContain(t('errors.agentStoppedWithError'));
        expect(card.getTextContent()).not.toContain('opencode_provider_session_error');
        if (reason) expect(card.getTextContent()).not.toContain('400');
        await card.pressByTestIdAsync('worker-update-details-toggle');
        expect(card.getTextContent()).toContain('opencode_provider_session_error');
        // Each code says what it is.
        expect(card.getTextContent()).toContain(t('approvals.failureTechnicalLabels.httpStatus'));
    });
    it('leads a Run whose answer could not be read with what the Agent wrote, once', async () => {
        const wrote = 'The model is unavailable right now (503).';
        const base = { v: 1, workerKind: 'execution_run', workerId: 'unreadable-answer', ownerState: 'failed',
            wake: 'needs_you', headline: 'Delegated task failed', canInspect: true,
            executionRunOutcome: { error: { code: 'invalid_output', message: wrote } },
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'invalid_output', source: 'unknown', occurredAt: 1000 },
        } satisfies WorkerUpdateV1;
        for (const update of [base, { ...base, result: wrote }]) {
            const card = await renderCard(update, getActiveServerSnapshot().serverId);
            expect(card.findByTestId('worker-update-issue')?.props.children).toBe(wrote);
            expect(card.getTextContent().split(wrote).length - 1).toBe(1);
        }
    });
    it('says that the pool of a refused Run has no account to use', async () => {
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'execution_run', workerId: 'refused-pool', ownerState: 'failed',
            wake: 'needs_you', headline: 'Background run failed', canInspect: true,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'no_eligible_member',
                source: 'unknown', occurredAt: 1000 } };
        const card = await renderCard(update, getActiveServerSnapshot().serverId);
        expect(card.findByTestId('worker-update-issue')?.props.children).toBe('This pool has no account that can be used. Add or reconnect an account in it, then try again.');
    });
    it('explains a Run credential refusal even when it carries only the typed code', async () => {
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'execution_run', workerId: 'refused-credential', ownerState: 'failed',
            wake: 'needs_you', headline: 'Background run failed', canInspect: true,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'credential_scope_denied',
                source: 'unknown', occurredAt: 1000 } };
        const card = await renderCard(update, getActiveServerSnapshot().serverId);
        expect(card.findByTestId('worker-update-issue')?.props.children).toBe(t('errors.permissionDenied'));
    });
    it.each([
        ['model_not_allowed', 'session.startFailure.teamCredentialBinding.model_not_allowed'],
        ['team_context_required', 'session.startFailure.teamCredentialBinding.runTeamContextRequired'],
    ] as const)('says why the shared Team credential refused a Run: %s', async (reason, words) => {
        const code = 'session_team_credential_binding_rejected';
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'execution_run', workerId: 'refused-team-model', ownerState: 'failed',
            wake: 'needs_you', headline: 'Delegated task failed', canInspect: true,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code, source: 'unknown', occurredAt: 1000,
                failureCause: { code, phase: 'client_start', failureReason: 'permission_denied', providerErrorCode: reason, retryable: false } } };
        const card = await renderCard(update, getActiveServerSnapshot().serverId);
        expect(card.findByTestId('worker-update-issue')?.props.children).toBe(t(words));
        expect(card.getTextContent()).not.toContain(t('approvals.failureNoReason'));
    });
    it('says once, in the words of the Run’s own page, that the Run never got the sign-in for its model', async () => {
        const failureCause = { phase: 'dispatch', errorClass: 'Error', errorCode: 'credential_scope_denied', httpStatus: null } as const;
        const runtimeIssueV1: SessionRuntimeIssueV1 = { v: 1, scope: 'primary_session', status: 'failed', code: 'claude_sdk_stream_error',
            source: 'stream_error', occurredAt: 1000, failureCause: { phase: 'turn', failureReason: 'unknown',
                code: 'credential_scope_denied', providerErrorCode: 'credential_scope_denied', actionCause: failureCause } };
        const update = composeExecutionRunWorkerUpdateV1({ runId: 'refused-run', sessionId: 'lead', status: 'failed', canInspect: true, runtimeIssueV1,
            result: 'Provider stream failed', executionRunOutcome: { error: { code: 'credential_scope_denied', message: 'Provider stream failed' } } });
        const page = presentExecutionRunFailure({ code: 'credential_scope_denied', failureCause, runtimeIssueV1 }, 'Claude')?.message;
        expect(page).toBe(t('session.startFailure.runCredentialUnavailable'));
        const card = await renderCard(update, getActiveServerSnapshot().serverId);
        expect(card.findByTestId('worker-update-issue')?.props.children).toBe(page);
        expect(card.getTextContent()).not.toContain('Provider stream failed');
        await card.pressByTestIdAsync('worker-update-details-toggle');
        expect(card.getTextContent()).toContain('Provider stream failed');
    });
    const failedRun = (issue: Partial<SessionRuntimeIssueV1>): SessionRuntimeIssueV1 => ({ v: 1, scope: 'primary_session',
        status: 'failed', code: 'agent_session_error', source: 'agent_session_error', occurredAt: 1000, agentId: 'codex', ...issue });
    // What the Run's computer sends to the Session that started it: the recovery facts and the Team's typed reason.
    const reported = (issue: SessionRuntimeIssueV1, canInspect = true) => {
        const { teamCredential } = projectTeamCredentialRuntimeIssueForSharedSessionV1(issue);
        return composeExecutionRunWorkerUpdateV1({ runId: 'failed-run', sessionId: 'lead', status: 'failed', canInspect,
            runtimeIssueV1: { ...projectSessionRuntimeIssueMetadataV1(issue), ...(teamCredential ? { teamCredential } : {}) } });
    };
    const teamRefusal = (reasonCode: NonNullable<SessionRuntimeIssueV1['teamCredential']>['reasonCode']) => failedRun({
        code: 'team_credential', source: 'team_credential', sanitizedPreview: 'Shared Team credential refused the request',
        teamCredential: { v: 1, resourceId: 'shared', reasonCode } });
    it.each([
        ...(['model_not_granted', 'model_selection_required', 'provider_connection_not_found', 'provider_compatibility_unverified',
            'provider_model_not_found', 'provider_model_config_option_unsupported'] as const).map(code => [code, failedRun({ code,
            failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', retryable: false } })] as const),
        ...(['connected_service_credential_reconnect_required', 'team_seat_required', 'model_not_allowed', 'resource_changed',
            'broker_unavailable', 'update_required'] as const).map(reason => [reason, teamRefusal(reason)] as const),
    ])('gives the reason that the Run’s own page gives: %s', async (_name, issue) => {
        const page = presentExecutionRunFailure({ code: issue.code, runtimeIssueV1: issue }, 'Codex')?.message;
        expect(page).not.toBe(t('errors.agentStoppedWithError'));
        const card = await renderCard(reported(issue), getActiveServerSnapshot().serverId);
        const row = card.findByTestId('worker-update-issue');
        expect(row?.props.children).toBe(page);
        // A long reason wraps in full; only the card's head is cut to one line.
        expect(row?.props.numberOfLines).toBeUndefined();
    });
    it('points to the Run where its report leaves out the provider’s own message', async () => {
        const issue = failedRun({ code: 'dependency_failure', source: 'dependency_failure', failureCause: { phase: 'turn',
            failureReason: 'unknown', providerErrorMessage: 'The upload service refused the file.' } });
        expect(presentExecutionRunFailure({ code: issue.code, runtimeIssueV1: issue })?.message).toBe('The upload service refused the file.');
        const card = await renderCard(reported(issue), getActiveServerSnapshot().serverId);
        expect(card.findByTestId('worker-update-issue')?.props.children)
            .toBe(`${t('errors.agentStoppedWithError')} ${t('runs.runDetails.openForDetails')}`);
        await card.unmount();
        // Without a page to open, the row promises none.
        const closed = await renderCard(reported(issue, false), getActiveServerSnapshot().serverId);
        expect(closed.findByTestId('worker-update-issue')?.props.children).toBe(t('errors.agentStoppedWithError'));
    });
    it('says that access to the shared model ended when the Run was forbidden', async () => {
        const card = await renderCard(reported(teamRefusal('resource_forbidden')), getActiveServerSnapshot().serverId);
        expect(card.findByTestId('worker-update-issue')?.props.children)
            .toBe(t('session.startFailure.teamCredentialBinding.access_removed'));
    });
    it.each(['disabled', 'shared_connection_off'] as const)(
        'says that the shared credential refused, without a reason this reader isn’t told or that has no sentence: %s', async reason => {
        const card = await renderCard(reported(teamRefusal(reason)), getActiveServerSnapshot().serverId);
        expect(card.findByTestId('worker-update-issue')?.props.children).toBe(t('session.startFailure.cause.teamCredential'));
    });
    it('says that the program of the Agent ended, as the Run’s own page does', async () => {
        const issue = failedRun({ code: 'agent_process_exit', source: 'agent_process_exit', agentId: 'opencode' });
        const sentence = t('session.transcriptTurnEnd.programEnded', { agent: 'OpenCode' });
        expect(presentExecutionRunFailure({ code: issue.code, runtimeIssueV1: issue })?.message).toBe(sentence);
        const card = await renderCard(reported(issue), getActiveServerSnapshot().serverId);
        expect(card.findByTestId('worker-update-issue')?.props.children).toBe(sentence);
        expect(card.getTextContent()).not.toContain(t('approvals.failureNoReason'));
    });
    it('says that no reason was recorded when a failed Run carries no cause at all', async () => {
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'execution_run', workerId: 'no-cause', ownerState: 'failed',
            wake: 'needs_you', headline: 'Background run failed', canInspect: true,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'execution_run_failed', source: 'unknown', occurredAt: 1000 } };
        const card = await renderCard(update, getActiveServerSnapshot().serverId);
        expect(card.findByTestId('worker-update-issue')?.props.children)
            .toBe(`${t('errors.agentStoppedWithError')} ${t('approvals.failureNoReason')}`);
        expect(card.getTextContent()).not.toContain('execution_run_failed');
    });
    it('says that the setup failed when that stopped the Run', async () => {
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'execution_run', workerId: 'setup-failed', ownerState: 'failed',
            wake: 'needs_you', headline: 'Background run failed', canInspect: true,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'project_setup_step_failed', source: 'unknown', occurredAt: 1000 } };
        const card = await renderCard(update, getActiveServerSnapshot().serverId);
        expect(card.findByTestId('worker-update-issue')?.props.children).toBe(t('projects.scripts.setup.failed'));
    });
    it('says a raw schema failure once, as one line, with the raw text behind Details', async () => {
        const raw = '[\n  {\n    "code": "unrecognized_keys",\n    "keys": ["diagnostics"],\n    "message": "Unrecognized key: \\"diagnostics\\""\n  }\n]';
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'execution_run', workerId: 'schema-failed', ownerState: 'failed',
            wake: 'needs_you', headline: 'Background run failed', canInspect: false,
            result: `Native Agent session turn failed: ${raw}`,
            runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code: 'agent_session_error', source: 'agent_session_error',
                occurredAt: 1000, sanitizedPreview: raw } };
        const card = await renderCard(update, getActiveServerSnapshot().serverId);
        // One plain line; the Agent's own text and the schema JSON wait behind Details.
        expect(card.getTextContent()).toContain(t('errors.agentStoppedWithError'));
        expect(card.getTextContent()).not.toContain('Native Agent session turn failed');
        expect(card.getTextContent()).not.toContain('unrecognized_keys');
        expect(card.findAllHostsByTestId('worker-update-result')).toHaveLength(0);
        await card.pressByTestIdAsync('worker-update-details-toggle');
        expect(card.getTextContent().split('unrecognized_keys').length - 1).toBe(1);
    });
    it('keeps historical results while only the latest update for each worker answers its current request', async () => {
        const serverId = getActiveServerSnapshot().serverId;
        const lead = createSessionFixture({ id: 'lead', serverId, active: true });
        let worker = createSessionFixture({ id: 'worker', serverId, active: true,
            metadata: { path: '/project', host: 'tester.local', homeDir: '/Users/tester', machineId: 'machine-1', flavor: 'claude' },
            pendingPermissionRequestCount: 1, pendingRequestObservedAt: Date.now(),
            agentState: { requests: { first: { tool: 'Bash', arguments: { command: 'first command' }, createdAt: 1 } } },
        });
        const other = createSessionFixture({ id: 'other', serverId, active: true,
            metadata: { path: '/project', host: 'tester.local', homeDir: '/Users/tester', machineId: 'machine-1', flavor: 'claude' },
            pendingPermissionRequestCount: 1, pendingRequestObservedAt: Date.now(),
            agentState: { requests: { other: { tool: 'Bash', arguments: { command: 'other worker command' }, createdAt: 1 } } },
        });
        const update = (result: string, workerId = worker.id): WorkerUpdateV1 => ({
            v: 1, workerKind: 'session', workerId, ownerState: 'needs_input', wake: 'needs_you',
            headline: 'Worker question', result, canInspect: true, transcriptPointer: { kind: 'session', sessionId: workerId },
        });
        const first = workerMessage('first-update', update('First result'));
        const second = workerMessage('second-update', update('Later result'));
        const otherMessage = workerMessage('other-update', update('Other result', other.id));
        const publish = (messages: readonly WorkerMessage[]) => act(() => {
            storage.getState().applySessions([lead, worker, other]);
            storage.setState({ sessionMessages: { ...storage.getState().sessionMessages,
                [lead.id]: createSessionMessagesFixture({ isLoaded: true, messageIdsOldestFirst: messages.map(message => message.id),
                    messagesById: Object.fromEntries(messages.map(message => [message.id, message])), messagesVersion: messages.length }),
                [worker.id]: createSessionMessagesFixture({ isLoaded: true }),
                [other.id]: createSessionMessagesFixture({ isLoaded: true }),
            } });
        });
        const rows = (messages: readonly WorkerMessage[]) => <AppSessionTranscriptSourceProvider sessionId={lead.id} serverId={serverId}>
            {messages.map(message => <TranscriptEventRow key={message.id} messageId={message.id} event={message.event} sessionId={lead.id}
                serverId={serverId} localId={message.localId} createdAt={message.createdAt} />)}
        </AppSessionTranscriptSourceProvider>;
        publish([first]);
        screen = await renderScreen(rows([first]));
        expect(screen.findByTestId('worker-update-answers'), screen.getTextContent()).not.toBeNull();
        expect(screen.findByTestId('permission-footer.allow'), screen.getTextContent()).not.toBeNull();
        await screen.pressByTestIdAsync('permission-footer.allow');
        await vi.waitFor(() => expect(sessionRpcTransport).toHaveBeenLastCalledWith(expect.objectContaining({
            sessionId: worker.id, method: RPC_METHODS.SESSION_PERMISSION_RESPOND,
            payload: { id: 'first', requestCreatedAt: 1, approved: true },
        })));
        worker = { ...worker, agentStateVersion: worker.agentStateVersion + 1, pendingPermissionRequestCount: 0,
            agentState: { requests: {} } };
        publish([first]);
        expect(screen.findByTestId('worker-update-answers')).toBeNull();
        worker = { ...worker, agentStateVersion: worker.agentStateVersion + 1, pendingPermissionRequestCount: 1,
            agentState: { requests: { second: { tool: 'Bash', arguments: { command: 'different command' }, createdAt: 2 } } } };
        publish([first, second, otherMessage]);
        await screen.update(rows([first, second, otherMessage]));
        const cards = screen.findAll(node => node.type === WorkerUpdateCard);
        expect(cards).toHaveLength(3);
        const answersIn = (card: typeof cards[number]) => card.findAll(node => node.props.testID === 'worker-update-answers' && typeof node.type === 'string');
        expect(answersIn(cards[0])).toHaveLength(0);
        expect(answersIn(cards[1])).toHaveLength(1);
        expect(answersIn(cards[2])).toHaveLength(1);
        // A request the worker has moved past is told in the past tense, not as a live ask.
        const stateWord = (card: typeof cards[number]) => card.findAll(node => node.props.testID === 'worker-update-state' && typeof node.type === 'string')[0]?.props.children;
        expect(stateWord(cards[0])).toBe(`${t('sessionWork.workerUpdate.state.neededYou')} ·\u00A0Worker question`);
        expect(stateWord(cards[1])).toBe(`${t('sessionWork.workerUpdate.state.needsYou')} ·\u00A0Worker question`);
        expect(stateWord(cards[2])).toBe(`${t('sessionWork.workerUpdate.state.needsYou')} ·\u00A0Worker question`);
        expect(screen.getTextContent()).toContain('First result');
        expect(screen.getTextContent()).toContain('Later result');
        expect(screen.getTextContent()).toContain('different command');
    });

    it('does not borrow current answer eligibility from another Home or a historical window with newer rows missing', async () => {
        const serverId = getActiveServerSnapshot().serverId;
        const worker = createSessionFixture({ id: 'worker-window', serverId, active: true,
            pendingPermissionRequestCount: 1, pendingRequestObservedAt: Date.now(),
            agentState: { requests: { current: { tool: 'Bash', arguments: { command: 'current command' }, createdAt: 1 } } },
        });
        storage.getState().applySessions([worker]);
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'session', workerId: worker.id,
            ownerState: 'needs_input', wake: 'needs_you', headline: 'Historical question', result: 'Retained result', canInspect: true };
        for (const source of [
            createTestSessionTranscriptSource({ sessionId: 'lead', serverId: 'another-home', messages: [workerMessage('old', update)] }),
            createTestSessionTranscriptSource({ sessionId: 'lead', serverId, messages: [workerMessage('old', update)],
                history: { useState: () => ({ isLoaded: true, hasOlder: true, isLoadingOlder: false, hasNewer: true }) } }),
        ]) {
            screen = await renderWithSessionTranscriptSource(<WorkerUpdateCard update={update} messageId="old" serverId={serverId} />, source);
            expect(screen.findByTestId('worker-update-answers')).toBeNull();
            expect(screen.getTextContent()).toContain('Retained result');
            await screen.unmount();
            screen = null;
        }
    });

    it('answers a waiting worker on its needs-you card, through that worker session\'s own approval custody', async () => {
        const serverId = getActiveServerSnapshot().serverId;
        const worker = createSessionFixture({
            id: 'worker-needs-you', serverId, active: true,
            metadata: { path: '/project', host: 'tester.local', homeDir: '/Users/tester', machineId: 'machine-1', flavor: 'claude' },
            pendingPermissionRequestCount: 1, pendingRequestObservedAt: 1,
            agentState: { requests: { 'worker-request': { tool: 'Bash', arguments: { command: 'pnpm test:e2e' }, createdAt: 1 } } },
        });
        storage.getState().applySessions([worker]);
        storage.setState({ sessionMessages: { ...storage.getState().sessionMessages, [worker.id]: createSessionMessagesFixture({ isLoaded: true }) } });

        const card = await renderCard({
            v: 1, workerKind: 'session', workerId: worker.id, ownerState: 'needs_input', wake: 'needs_you',
            headline: 'Checkout UI retry states', canInspect: true, transcriptPointer: { kind: 'session', sessionId: worker.id },
        }, serverId);

        expect(card.findHostByTestId('worker-update-state')?.props.children).toBe(`${t('sessionWork.workerUpdate.state.needsYou')} ·\u00A0Checkout UI retry states`);
        expect(card.findByTestId('worker-update-answers')).not.toBeNull();
        // No pane host around this card: Peek is not offered where it could not open.
        expect(card.findByTestId('worker-update-peek')).toBeNull();
        expect(card.getTextContent()).toContain('pnpm test:e2e');
        await card.pressByTestIdAsync('permission-footer.allow');
        await vi.waitFor(() => expect(sessionRpcTransport).toHaveBeenLastCalledWith(expect.objectContaining({
            sessionId: worker.id, method: RPC_METHODS.SESSION_PERMISSION_RESPOND,
            payload: { id: 'worker-request', requestCreatedAt: 1, approved: true },
        })));
    });

    it('shows no answer controls on a healthy card or once nothing is waiting, and keeps one quiet way in', async () => {
        const serverId = getActiveServerSnapshot().serverId;
        const worker = createSessionFixture({ id: 'worker-settled', serverId, active: true, agentState: { requests: {} } });
        storage.getState().applySessions([worker]);

        const card = await renderCard({
            v: 1, workerKind: 'session', workerId: worker.id, ownerState: 'settled', wake: 'finished',
            headline: 'Support runbook', result: 'Runbook drafted.', canInspect: true,
            transcriptPointer: { kind: 'session', sessionId: worker.id },
        }, serverId);

        expect(card.findByTestId('worker-update-answers')).toBeNull();
        expect(card.findByTestId('permission-prompt-card')).toBeNull();
        expect(card.findAllHostsByTestId('worker-update-inspect')).toHaveLength(1);
        expect(card.findAllHostsByTestId('worker-update-action:review')).toHaveLength(0);
    });

    it('uses the shared translated outcome without repeating the worker title and keeps a custom summary', async () => {
        const serverId = getActiveServerSnapshot().serverId;
        const worker = createSessionFixture({ id: 'worker-headline', serverId,
            metadata: { name: 'Review the rollback plan', path: '/project', host: 'qa' } });
        storage.getState().applySessions([worker]);
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'session', workerId: worker.id,
            ownerState: 'settled', wake: 'finished', headline: 'Review the rollback plan · settled', canInspect: false };
        const card = await renderCard(update, serverId);
        expect(card.findHostByTestId('worker-update-state')?.props.children).toBe(t('sessionWork.workerUpdate.state.finished'));
        await card.update(<WorkerUpdateCard update={{ ...update, headline: '2 findings' }} serverId={serverId} />);
        expect(card.findHostByTestId('worker-update-state')?.props.children).toBe(`${t('sessionWork.workerUpdate.state.finished')} ·\u00A02 findings`);
    });

    it('gives a workflow run that needs you one primary Review, to the exact step in its Home', async () => {
        const navigate = vi.fn();
        const card = await renderCard({
            v: 1, workerKind: 'workflow_run', workerId: 'run_release', ownerState: 'running', wake: 'needs_you',
            headline: 'Prepare the 0.3 release', result: 'Write changelog is waiting for your review.', canInspect: true,
            transcriptPointer: { kind: 'workflow_run', runId: 'run_release', invocationRecordId: 'inv_changelog' },
        }, 'home-a', navigate);

        expect(card.findAllHostsByTestId('worker-update-inspect')).toHaveLength(0);
        await card.pressByTestIdAsync('worker-update-action:review');
        expect(navigate).toHaveBeenCalledWith('/workflows/runs/run_release?invocationId=inv_changelog&serverId=home-a');
    });

    it('states a workflow run\'s step progress as a footer fact when this device knows the run in its Home', async () => {
        act(() => {
            storage.setState({ profileScope: { serverId: 'home-a', accountId: 'account-a' } });
            storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(
                createWorkflowRunSummaryFixture({ id: 'run_review', state: 'succeeded', stepProgress: { completed: 12, total: 12 } }),
                { kind: 'available', value: { title: 'Review each changed file' } },
            )]);
        });
        const update: WorkerUpdateV1 = {
            v: 1, workerKind: 'workflow_run', workerId: 'run_review', ownerState: 'succeeded', wake: 'finished',
            headline: 'Review each changed file', result: '12 files reviewed.', canInspect: true,
            transcriptPointer: { kind: 'workflow_run', runId: 'run_review' },
        };
        const card = await renderCard(update, 'home-a');
        expect(card.findHostByTestId('worker-update-fact:progress')?.props.children)
            .toBe(t('workflows.list.stepsProgress', { completed: 12, total: 12 }));
        await card.unmount();

        // The same opaque run id on another Home is a different run: no fact is borrowed from it.
        const elsewhere = await renderCard(update, 'home-b');
        expect(elsewhere.findAllHostsByTestId('worker-update-fact:progress')).toHaveLength(0);
    });

    it('rings a failed run and keeps its way in quiet, with no primary', async () => {
        const navigate = vi.fn();
        const card = await renderCard({
            v: 1, workerKind: 'execution_run', workerId: 'run_scout', ownerState: 'failed', wake: 'finished',
            headline: 'Scout · flaky webkit tests', result: 'build-vps went offline 4 minutes in.', canInspect: true,
            transcriptPointer: { kind: 'execution_run', sessionId: 'lead', runId: 'run_scout' },
        }, 'home-a', navigate);

        expect(card.findHostByTestId('worker-update-state')?.props.children).toBe(t('sessionWork.workerUpdate.state.failed'));
        expect(card.findAllHostsByTestId('worker-update-action:review')).toHaveLength(0);
        await card.pressByTestIdAsync('worker-update-inspect');
        expect(navigate).toHaveBeenCalledTimes(1);
    });
    // R11 M9: "Workflow succeeded · finished" said one fact twice; the run's name leads and the state word speaks once.
    it('names a content-free workflow run by its workflow and states its outcome once', async () => {
        act(() => {
            storage.setState({ profileScope: { serverId: 'home-a', accountId: 'account-a' } });
            storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(
                createWorkflowRunSummaryFixture({ id: 'run_named', state: 'succeeded' }),
                { kind: 'available', value: { title: 'FIN D06 Named Workflow' } },
            )]);
        });
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'workflow_run', workerId: 'run_named', ownerState: 'succeeded',
            wake: 'finished', headline: composeWorkflowRunWorkerUpdateHeadlineV1({ ownerState: 'succeeded' }), canInspect: false };
        const card = await renderCard(update, 'home-a');
        expect(card.findHostByTestId('worker-update-title')?.props.children).toBe('FIN D06 Named Workflow');
        expect(card.findHostByTestId('worker-update-state')?.props.children).toBe(t('sessionWork.workerUpdate.state.finished'));
        await card.unmount();
        // Unknown on this device: the kind names it, still with one state word.
        const unknown = await renderCard({ ...update, workerId: 'run_unknown' }, 'home-a');
        expect(unknown.findHostByTestId('worker-update-title')?.props.children).toBe(t('sessionWork.kinds.workflowRun'));
        expect(unknown.findHostByTestId('worker-update-state')?.props.children).toBe(t('sessionWork.workerUpdate.state.finished'));
        await unknown.unmount();
    });

    it('names a content-free failed run by its kind with one state word, and does not repeat the kind beside it', async () => {
        const card = await renderCard({ v: 1, workerKind: 'execution_run', workerId: 'run_plain', ownerState: 'failed',
            wake: 'needs_you', headline: composeExecutionRunWorkerUpdateHeadlineV1('failed'), canInspect: false },
        getActiveServerSnapshot().serverId);
        expect(card.findHostByTestId('worker-update-title')?.props.children).toBe(t('sessionWork.kinds.backgroundRun'));
        expect(card.findHostByTestId('worker-update-state')?.props.children).toBe(t('sessionWork.workerUpdate.state.failed'));
        expect(String(card.findHostByTestId('worker-update-kind')?.props.children ?? '')).not.toContain(t('sessionWork.kinds.backgroundRun'));
    });

    it('names a Run by the name its own Session knows it by, and marks it with the Agent that ran it', async () => {
        const serverId = getActiveServerSnapshot().serverId;
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'execution_run', workerId: 'run_scribe', ownerState: 'succeeded',
            wake: 'finished', headline: composeExecutionRunWorkerUpdateHeadlineV1('succeeded'), canInspect: false, engine: { agentId: 'claude' } };
        // Only the Run lookup is read here; the rest of the Session's Work sources is not this card's.
        const sources = { sessionId: 'lead', serverId, agentActivity: {
            readExecutionRunEntry: (runId: string) => runId === 'run_scribe' ? { title: 'Scribe' } : null,
        } } as unknown as SessionWorkSources;
        const source = createTestSessionTranscriptSource({ sessionId: 'lead', serverId, navigate: () => {}, messages: [workerMessage('update', update)] });
        screen = await renderWithSessionTranscriptSource(<SessionWorkSourcesProvider value={sources}>
            <WorkerUpdateCard update={update} messageId="update" serverId={serverId} />
        </SessionWorkSourcesProvider>, source);
        expect(screen.findHostByTestId('worker-update-title')?.props.children).toBe('Scribe');
        expect(screen.findAllByType(AgentIcon).map(mark => mark.props.agentId)).toEqual(['claude']);
    });
});
