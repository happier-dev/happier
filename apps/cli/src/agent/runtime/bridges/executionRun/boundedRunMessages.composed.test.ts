import { mkdir, readFile, rename, rmdir } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () =>
    import('@/plugins/projection/registry/builtIn/locators.testkit'));
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return createBundledPluginPublicationFsFixture(actual);
});

import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { AgentSessionProviderBindingV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionTranscriptObservationInputSchema } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import type { PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { ExecutionRunGetResponseSchema, isExecutionRunActive, resolveExecutionRunInteractionAffordances, type ExecutionRunPublicState, type ExecutionRunResultContractV1 } from '@happier-dev/protocol';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { resolveSessionClientDurableMutationOutboxPath } from '@/api/session/client/transport/mutations/sessionClientDurableMutationPersistence';
import { configuration } from '@/configuration';
import { createRpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { createProviderRuntimeStateStore } from '@/providers/runtimeState';
import { OTHER_DEVICE_HEADER, withAdmittedSessionRun, type AdmittedSessionRunFixture } from './testkit/admittedSessionRun.composed';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';
import type { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import { shareSessionCommittedTranscriptLocalIds } from '@happier-dev/agent-session-host/committedTranscriptLocalIdBaseline';
import { projectRuntimeTranscriptEvent, type RuntimeTranscriptProjectionSession } from '@happier-dev/agent-session-host/projectRuntimeTranscriptEvent';

type RequestedAction = Extract<PendingRequestedActionV1, { v: 1 }>['kind'];

/**
 * A handed-off task works on in the background of a Session while the person writes to it.
 * The message takes the person's whole way: Home's Pending queue for this Run, the Session client that
 * claims from it, the Run host and its bounded loop. Only Home's sockets and the Agent's SDK are stood in for.
 */
async function withHandedOffTask(
    options: Readonly<{ steer?: true; kept?: boolean; startedBy?: string; resultContract?: ExecutionRunResultContractV1;
        isolatedRunOwner?: boolean;
        /** What a kept Run starts with; otherwise its first message is written into its conversation. */
        first?: Readonly<{ intent: 'agent'; instructions: string; intentInput: unknown }>;
        ioMode?: 'request_response' | 'streaming';
        /** The Provider connection and model the Run is started with, as the daemon prepares them. */
        provider?: Readonly<{ connectionId: string; modelId: string; endpointUrl: string }>;
        beforeNativeOpen?: () => Promise<void>;
        scheduleAcceptance?: Parameters<typeof createNativeSessionBoundary>[1]; onSteerRefused?: () => void;
        transcriptSaveFault?: NonNullable<Parameters<typeof withAdmittedSessionRun>[0]>['transcriptSaveFault'];
        /** The Agent takes the message at once and answers the command only when this settles. */
        answerLate?: (text: string) => Promise<void> | undefined }>,
    run: (task: Readonly<{
        native: ReturnType<typeof createNativeSessionBoundary>;
        sidechainId: string;
        fixture: AdmittedSessionRunFixture;
        runId: string;
        send(text: string, action?: RequestedAction): Promise<void>;
        /** The Run states told to every open App since the start, oldest first. */
        published: readonly ExecutionRunPublicState[];
        rows(): Promise<ReadonlyArray<Readonly<{ localId: string; deliveryStatus: Readonly<{ status: string; reason?: string }> }>>>;
        accepted(localId: string): Promise<void>;
        /** How many rows of the Run's conversation hold this text. */
        stored(text: string): number;
        /** The Run's stored messages, one per row, oldest first; its steps and its result are not among them. */
        storedAnswers(): readonly string[];
        /** Whether an open page of the Run got this text while it was being written. */
        shownLive(text: string): boolean;
        /** Everything sent to the Session's transcript with this text, growing or complete. */
        sent(text: string): readonly string[];
        readRun(): ReturnType<NonNullable<AdmittedSessionRunFixture['bridge']>['getPublic']>;
        waitForEnd(): Promise<void>;
        reopen(): Promise<void>;
        stopReopenedTurn(): Promise<void>;
        stopTurn(): Promise<void>;
    }>) => Promise<void>,
): Promise<void> {
    const published: ExecutionRunPublicState[] = [];
    const transcript: unknown[] = [];
    const live: unknown[] = [];
    const providerBinding = options.provider && AgentSessionProviderBindingV1Schema.parse({ connectionId: options.provider.connectionId,
        model: { id: options.provider.modelId, name: options.provider.modelId },
        upstream: { protocol: 'openai-chat', normalizedUrl: options.provider.endpointUrl, credential: 'apiKey' }, materialization: { v: 1, kind: 'spawnEnv' } });
    await withAdmittedSessionRun({ parentRuntime: !options.isolatedRunOwner, directOwner: true,
        ...(providerBinding ? { providerLaunch: { prepareLaunch: async () => ({ environment: {}, unsetEnvKeys: [], providerBinding, additionalRedactionValues: [],
            sanitizeDiagnosticText: (value: string) => value, revalidateBeforeCommit: async () => ({ ok: true as const }), cleanupOnExit: null }) } } : {}),
        // A kept Run's own first message comes from this computer, not from a person at the App.
        verifiedRunPendingSender: options.first ? 'authenticatedMachine' : 'authenticatedAccount',
        observePublicRunState: state => published.push(state),
        ...(options.steer ? { steer: true } : {}), ...(options.kept ? { resume: true } : {}), observeLiveTranscript: body => live.push(body),
        observeTranscriptObservation: row => transcript.push(row),
        transcriptSaveFault: options.transcriptSaveFault, run: async fixture => {
            const initialBridge = fixture.bridge;
            if (!initialBridge) throw new Error('Expected the attached Session Run owner');
            let bridge = initialBridge;
            const native = createNativeSessionBoundary(undefined, options.scheduleAcceptance);
            fixture.nativeOpen.mockImplementation(async request => {
                if (options.beforeNativeOpen) await options.beforeNativeOpen();
                const runtime = await native.open(request);
                return options.onSteerRefused || options.answerLate ? { ...runtime, async send(input) {
                    if (input.delivery.kind !== 'steer' || !options.onSteerRefused) {
                        const result = await runtime.send(input);
                        await options.answerLate?.(input.input.text);
                        return result;
                    }
                    options.onSteerRefused();
                    return { status: 'rejected', retryable: false, diagnostic: { code: 'fixture_steer_refused', severity: 'warning' } };
                } } : runtime;
            });
            // The same registration the Session client makes for its Run host.
            const unsubscribe = fixture.session.subscribeExecutionRunPendingTarget(id => bridge.reconcilePendingExecutionRunTarget(id));
            const { runId, sidechainId } = await fixture.start({ instructions: options.kept ? '' : 'Tidy the release notes.', intent: 'delegate', ...options.first,
                ...(options.kept ? { runClass: 'long_lived', retentionPolicy: 'resumable' } as const
                    : { runClass: 'bounded', retentionPolicy: 'ephemeral' } as const),
                ioMode: options.ioMode ?? (options.kept ? 'request_response' : 'streaming'), permissionMode: 'workspace_write',
                ...(options.provider ? { modelSelection: { agentTargetKey: `agent:${fixture.agentIdentity.pluginId}/${fixture.agentIdentity.localId}`,
                    providerConnectionId: ProviderConnectionIdSchema.parse(options.provider.connectionId), modelId: options.provider.modelId } } : {}),
                ...(options.resultContract ? { resultContract: options.resultContract } : {}),
                actionRequestAttributionV1: { requestRef: 'start', requester: { serverId: 'srv_admitted_home', accountId: options.startedBy ?? 'alice' },
                    persona: { serverId: 'srv_admitted_home', sessionId: fixture.session.sessionId }, origin: null } });
            const pendingUrl = `${fixture.serverHttpBaseUrl}/v2/sessions/${fixture.session.sessionId}/execution-runs/${runId}/pending`;
            const headers = { authorization: `Bearer ${fixture.credentials.token}`, 'content-type': 'application/json',
                [OTHER_DEVICE_HEADER]: '1' };
            try {
                const task: Parameters<typeof run>[0] = { native, fixture, runId, sidechainId, published,
                    async send(text, action = 'enqueue') {
                        const response = await fetch(pendingUrl, { method: 'POST', headers, body: JSON.stringify({ v: 1, localId: text,
                            targetMachineId: fixture.requesterWorkAttributionV1.machineId, requestedAction: { v: 1, kind: action },
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text },
                                meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }) });
                        expect(response.status, await response.text()).toBe(200);
                    },
                    rows: async () => (await (await fetch(pendingUrl, { headers })).json()).pending,
                    accepted: async localId => await vi.waitFor(async () => expect(
                        await fixture.session.readDurableProviderInputAcceptanceV1(localId, runId)).toBe('accepted')),
                    stored: text => new Set(transcript.filter(row => JSON.stringify(row).includes(text)).map(row => (row as { localId?: string }).localId)).size,
                    storedAnswers: () => [...new Map(transcript.map(row => [(row as { localId?: string }).localId, JSON.stringify(row)] as const)
                        .filter(([, row]) => row.includes('"type":"message"'))).values()],
                    shownLive: text => live.some(body => JSON.stringify(body).includes(text)),
                    sent: text => [...live, ...transcript].map(row => JSON.stringify(row)).filter(row => row.includes(text)),
                    readRun: () => bridge.getPublic(runId),
                    waitForEnd: async () => { await bridge.waitForTerminal(runId); },
                    async reopen() {
                        await bridge.stop(runId);
                        await bridge.waitForTerminal(runId);
                        bridge = await fixture.restartRunHost();
                        await expect(bridge.ensure(runId, { resume: true })).resolves.toEqual({ ok: true });
                    },
                    async stopReopenedTurn() {
                        await expect(bridge.stop(runId, bridge.get(runId), { stoppedByPerson: true }))
                            .resolves.toMatchObject({ ok: true });
                    },
                    async stopTurn() {
                        const { occurrenceId, current } = bridge.getPublic(runId)!.inputTurns!;
                        await bridge.cancelCurrentTurn(runId, { occurrenceId: occurrenceId!, turnId: current!.turnId });
                    },
                };
                if (!options.beforeNativeOpen) {
                    if (options.kept && !options.first) await task.send('Tidy the release notes.');
                    await vi.waitFor(() => expect(native.inputs).toHaveLength(1), { timeout: 30_000 });
                    if (options.kept && !options.first) await task.accepted('Tidy the release notes.');
                }
                await run(task);
            } finally {
                unsubscribe();
                await bridge.stop(runId);
            }
        } });
}

const answer = (summary: string) => JSON.stringify({ summary, deliverables: [] });

it('keeps the answer empty when a one-task Run in a Session finishes without assistant text', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ first: { intent: 'agent', instructions: 'Finish without replying.', intentInput: undefined } }, async task => {
        task.native.complete(null);
        await task.waitForEnd();
        expect(task.readRun()?.status).toBe('succeeded');
        expect(task.sent('Completed.')).toEqual([]);
    });
});

it.each([
    { reply: '{"fixed":true}', turn: { state: 'completed', result: { kind: 'json', value: { fixed: true } } } },
    { reply: 'It is fixed.', turn: { state: 'failed', error: { code: 'invalid_output' } } },
])('gives a kept Run its task and answer form for the first message only ($reply)', { timeout: 90_000 }, async ({ reply, turn }) => {
    await withHandedOffTask({ kept: true, first: { intent: 'agent', instructions: 'Repair the issue.', intentInput: { input: { issue: 42 },
        resultSchema: { type: 'object', properties: { fixed: { type: 'boolean' } }, required: ['fixed'], additionalProperties: false } } } }, async task => {
        const [first] = task.native.inputs;
        expect(first?.input.text).toContain('Repair the issue.');
        expect(first?.input.text).toContain('{"issue":42}');
        expect(first?.input.text).toContain('"required":["fixed"]');
        await task.accepted(first!.inputIds[0]!);
        task.native.complete(reply);
        // The answer form is for the host; a page gets the read result, not its raw text.
        expect(task.shownLive('fixed')).toBe(false);
        await vi.waitFor(() => expect(task.readRun()?.inputTurns?.last).toMatchObject({ inputIds: first!.inputIds, ...turn }), { timeout: 10_000 });

        await task.send('And in plain words?');
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        expect(task.native.inputs[1]?.input.text).not.toContain('"required":["fixed"]');
        await task.accepted('And in plain words?');
        task.native.complete('The index was stale.');
        await vi.waitFor(() => expect(task.readRun()?.inputTurns?.last).toMatchObject({ inputIds: ['And in plain words?'], state: 'completed' }), { timeout: 10_000 });
        expect(task.readRun()?.inputTurns?.last).not.toHaveProperty('error');
        expect(task.readRun()).toMatchObject({ status: 'running' });
    });
});

it.each([
    { intent: 'agent', ioMode: 'streaming', startedBy: 'alice' },
    { intent: 'agent', ioMode: 'request_response', startedBy: 'alice' },
    { intent: 'delegate', ioMode: 'request_response', startedBy: 'alice' },
    { intent: 'agent', ioMode: 'streaming', startedBy: 'bob' },
] as const)('shows the growing answer of a kept Run on its page only, and stores it once ($intent, $ioMode, started by $startedBy)', { timeout: 90_000 }, async ({ intent, ioMode, startedBy }) => {
    await withHandedOffTask({ kept: true, ioMode, startedBy, ...(intent === 'agent' ? { first: { intent, instructions: 'Tell a long story.', intentInput: {} } } : {}) }, async task => {
        await task.accepted(task.native.inputs[0]!.inputIds[0]!);
        for (const [half, end] of [['Once there was', ' a fox.'], ['Then there came', ' a hen.']] as const) {
            task.native.emit({ kind: 'message-delta', text: half });
            await vi.waitFor(() => expect(task.shownLive(half)).toBe(true), { timeout: 5_000 });
            task.native.complete(end);
            await vi.waitFor(() => expect(task.readRun()).toMatchObject({ status: 'running', turnInFlight: false }), { timeout: 10_000 });
            await vi.waitFor(() => expect(task.stored(half + end)).toBe(1), { timeout: 10_000 });
            expect(task.stored(half)).toBe(1);
            // Every row names the Run, so none of it is part of the Session's own conversation.
            for (const row of task.sent(half)) expect(row).toContain(`"sidechainId":"${task.sidechainId}"`);
            if (half.startsWith('Then')) return;
            await task.send('Go on');
            await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
            await task.accepted('Go on');
        }
    });
});

it.each([
    { startedBy: 'alice', ioMode: 'request_response' },
    { startedBy: 'alice', ioMode: 'streaming' },
    { startedBy: 'bob', ioMode: 'request_response' },
] as const)('writes each step of a kept Run once, on its page only, also after it was reopened (started by $startedBy, $ioMode)', { timeout: 90_000 }, async ({ startedBy, ioMode }) => {
    await withHandedOffTask({ kept: true, ioMode, startedBy, first: { intent: 'agent', instructions: 'Check the notes.', intentInput: {} } }, async task => {
        const work = async (step: string) => {
            task.native.emit({ kind: 'tool-call', toolCallId: step, path: `${step}.md` });
            task.native.emit({ kind: 'tool-result', toolCallId: step, output: `<file>\n00001| ${step} found\n00002| ${'x'.repeat(50_000)}\n</file>` });
            task.native.complete(`${step} done.`);
            await vi.waitFor(() => expect(task.stored(`${step} done.`)).toBe(1), { timeout: 10_000 });
            await vi.waitFor(() => expect(task.readRun()).toMatchObject({ status: 'running', turnInFlight: false }), { timeout: 10_000 });
            await vi.waitFor(() => expect([task.stored(`${step}.md`), task.stored(`${step} found`)]).toEqual([1, 1]), { timeout: 10_000 });
            // Every row names the Run, so none of it is part of the Session's own conversation.
            for (const row of task.sent(step)) expect(row).toContain(`"sidechainId":"${task.sidechainId}"`);
            // The Session's own writer reads the output and shortens the Agent's raw copy beside it.
            for (const row of task.sent(`${step} found`)) expect(row).toContain('…(truncated');
        };
        await task.accepted(task.native.inputs[0]!.inputIds[0]!);
        await work('first');

        const bridge = task.fixture.bridge!;
        expect(await bridge.stop(task.runId)).toMatchObject({ ok: true });
        expect(await bridge.ensure(task.runId, { resume: true })).toMatchObject({ ok: true });
        await task.send('Go on');
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        expect(task.native.opens.at(-1)).toMatchObject({ kind: 'resume' });
        await task.accepted('Go on');
        await work('second');
    });
});

it('continues a queued message after Stop of a reopened long-lived Run', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ kept: true, isolatedRunOwner: true }, async task => {
        task.native.complete(answer('First answer.'));
        await vi.waitFor(() => expect(task.readRun()).toMatchObject({ status: 'running', turnInFlight: false }), { timeout: 10_000 });

        await task.reopen();
        await task.send('Second message.');
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        await task.accepted('Second message.');
        expect(task.native.opens.at(-1)).toMatchObject({ kind: 'resume' });
        expect(task.readRun()).toMatchObject({ status: 'running', turnInFlight: true });
        await task.send('Third message.');
        expect(await task.rows())
            .toMatchObject([{ localId: 'Third message.', deliveryStatus: { status: 'queued' } }]);

        await task.stopReopenedTurn();
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(3), { timeout: 10_000 });
        expect(task.native.inputs[2]).toMatchObject({ inputIds: ['Third message.'] });
        await task.accepted('Third message.');
        task.native.complete(answer('Third answer.'));
        await vi.waitFor(() => expect(task.readRun()).toMatchObject({ status: 'running', turnInFlight: false }), { timeout: 10_000 });
    });
});

it('keeps the steps of a one-off "agent" Run out of the transcript', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ first: { intent: 'agent', instructions: 'Check the notes.', intentInput: {} } }, async task => {
        task.native.emit({ kind: 'tool-call', toolCallId: 'first', path: 'first.md' });
        task.native.emit({ kind: 'tool-result', toolCallId: 'first', output: { found: 'first found' } });
        task.native.complete('All checked.');
        await task.waitForEnd();
        expect(task.stored('All checked.')).toBeGreaterThan(0);
        expect(task.sent('first.md')).toEqual([]);
        expect(task.sent('first found')).toEqual([]);
    });
});

it('stores one answer when the computer loses its Home while a kept Run is writing', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ kept: true, first: { intent: 'agent', instructions: 'Tell a long story.', intentInput: {} } }, async task => {
        await task.accepted(task.native.inputs[0]!.inputIds[0]!);
        task.native.emit({ kind: 'message-delta', text: 'Once there was' });
        await vi.waitFor(() => expect(task.stored('Once there was')).toBe(1), { timeout: 5_000 });
        const homeIsBack = task.fixture.loseHome();
        const answerText = 'Once there was a fox and a hen.';
        const messageId = 'outage-native-answer';
        const turnId = task.native.inputs[0]!.delivery.turnId;
        task.native.emit({ kind: 'transcript-message-committed', role: 'assistant', messageId, text: answerText });
        const replay = readOwnRecord(task)(messageId, answerText, turnId);
        task.native.complete(null);
        homeIsBack();
        await replay;
        await vi.waitFor(() => expect(task.stored('Once there was a fox and a hen.')).toBe(1), { timeout: 30_000 });
        await vi.waitFor(() => expect(task.readRun()).toMatchObject({ status: 'running', turnInFlight: false }), { timeout: 30_000 });
        expect(task.stored('Once there was')).toBe(1);
    });
});

/** Project the native record of a finished message again, with its original message ID. */
const readOwnRecord = (task: Parameters<Parameters<typeof withHandedOffTask>[1]>[0]) => {
    const bridge = task.fixture.bridge as unknown as {
        createSessionOwnedRunScope(runId: string): { projectRunTranscriptSession(): RuntimeTranscriptProjectionSession } | null };
    const target = bridge.createSessionOwnedRunScope(task.runId)!.projectRunTranscriptSession();
    shareSessionCommittedTranscriptLocalIds(target, task.fixture.session);
    let sequence = 0;
    return (messageId: string, text: string, turnId?: string) => projectRuntimeTranscriptEvent({ session: target, provider: 'claude', event: {
        kind: 'transcript-message-committed', sessionId: task.fixture.session.sessionId, sequence: ++sequence, emittedAtMs: Date.now(),
        role: 'assistant', messageId, text, ...(turnId ? { turnId } : {}) } });
};

it.each([
    { kept: true, ioMode: 'streaming' }, { kept: true, ioMode: 'request_response' }, { kept: false, ioMode: 'streaming' },
    { kept: false, ioMode: 'request_response' },
] as const)('stores each message once when the Agent also hands over its own record (kept $kept, $ioMode)', { timeout: 90_000 }, async ({ kept, ioMode }) => {
    await withHandedOffTask({ kept, ioMode, first: { intent: 'agent', instructions: 'Check the notes.', intentInput: {} } }, async task => {
        if (kept) await task.accepted(task.native.inputs[0]!.inputIds[0]!);
        const record = readOwnRecord(task);
        const replyRows = vi.spyOn(task.fixture.session, 'readCommittedTranscriptMessageByLocalId');
        for (const [id, half, end] of [['m1', 'I look', ' at the notes.'], ['m2', 'They are', ' in order.'], ['m3', 'Anything', ' else?']] as const) {
            task.native.emit({ kind: 'message-delta', text: half });
            task.native.emit({ kind: 'message-delta', text: end });
            task.native.emit({ kind: 'transcript-message-committed', role: 'assistant', messageId: id, text: half + end });
            // Between the first two messages the Agent works; the third follows the second at once.
            if (id === 'm1') {
                task.native.emit({ kind: 'tool-call', toolCallId: 'read', path: 'notes.md' });
                task.native.emit({ kind: 'tool-result', toolCallId: 'read', output: 'the notes' });
            }
            await record(id, half + end);
            await record(id, half + end);
        }
        task.native.complete(null);
        if (kept) await vi.waitFor(() => expect(task.readRun()?.inputTurns?.last).toMatchObject({ state: 'completed' }), { timeout: 10_000 });
        else await task.waitForEnd();
        for (const text of ['I look at the notes.', 'They are in order.', 'Anything else?']) {
            await vi.waitFor(() => expect([text, task.stored(text)]).toEqual([text, 1]), { timeout: 10_000 });
        }
        expect(['I look', 'They are', 'Anything'].map(task.stored)).toEqual([1, 1, 1]);
        if (!kept) return;
        // Whoever waits for the reply gets the row of the last message.
        await vi.waitFor(() => expect(replyRows).toHaveBeenCalled(), { timeout: 10_000 });
        expect(replyRows.mock.calls).toHaveLength(1);
        expect(task.sent('Anything else?').at(-1)).toContain(`"localId":"${replyRows.mock.calls[0]![0]}"`);
    });
});

it('applies editor controls to the admitted Session Run only', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ kept: true, first: { intent: 'agent', instructions: 'Inspect the notes.', intentInput: {} } }, async task => {
        await task.accepted(task.native.inputs[0]!.inputIds[0]!);
        const { fixture, runId } = task;
        const { sessionId } = fixture.session;
        const bridge = fixture.bridge!;
        const active = bridge.get(runId)!;
        const { occurrenceId, current } = task.readRun()!.inputTurns!;
        const turn = { occurrenceId: occurrenceId!, turnId: current!.turnId };
        const { serverId, accountId: runtimeAccountId } = fixture.requesterWorkAttributionV1;
        const rpc = createRpcHandlerManager({ scopeKind: 'session', scopePrefix: sessionId, encryptionMode: 'plain' });
        registerExecutionRunActionRpcHandlers(rpc, {
            executor: createExecutionRunRpcActionExecutor({
                manager: bridge, policy: resolveExecutionRunPolicy(), isExecutionRunsEnabled: () => true,
                context: { sessionId, cwd: fixture.directory, serverId, runtimeAccountId },
            }),
            defaultSessionId: sessionId, serverId, runtimeAccountId,
        });
        const call = (method: string, params: Record<string, unknown>) => rpc.handleRequest({
            method: `${sessionId}:${method}`, params, callerAuthority: 'present_user',
            // This is the owner-less Session write context forwarded by Home for a different Account with edit access.
            authorization: { kind: 'session.write', sessionId },
        }, undefined, 'authenticated_home_socket');
        for (const foreign of [
            { runId: 'other-session-run', sessionId: 'other-session' },
            { runId: 'detached-owner-run', sessionId: null },
            { runId: 'workflow-owner-run', sessionId: null, originWorkflowRunId: 'owner-workflow' },
        ]) {
            await retainExecutionRunState({ ...active, ...foreign, callId: foreign.runId, sidechainId: foreign.runId,
                status: 'succeeded', finishedAtMs: active.startedAtMs + 1,
                requesterWorkAttributionV1: fixture.requesterWorkAttributionV1 });
            expect(await bridge.getForRequest(foreign.runId, foreign.sessionId, fixture.requesterWorkAttributionV1, { scopedWorkProof: undefined }), foreign.runId).not.toBeNull();
            expect(await call(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId: foreign.runId })).toMatchObject({
                ok: false, errorCode: 'execution_run_not_found',
            });
            expect(await call(SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1, { runId: foreign.runId, ...turn })).toMatchObject({
                ok: false, errorCode: 'execution_run_not_found',
            });
        }
        const cancelled = await call(SESSION_RPC_METHODS.EXECUTION_RUN_CANCEL_TURN_V1, { runId, ...turn });
        expect(cancelled, JSON.stringify(cancelled)).toMatchObject({ ok: true });
        await vi.waitFor(() => expect(task.readRun()).toMatchObject({ status: 'running', inputTurns: { last: { state: 'cancelled' } } }));
        expect(await call(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId })).toMatchObject({ ok: true, status: 'cancelled' });
        expect(task.readRun()?.status).toBe('cancelled');
    });
});

it('stores an interrupted answer of a kept Run once when the Agent names it afterwards', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ kept: true, first: { intent: 'agent', instructions: 'Tell a long story.', intentInput: {} } }, async task => {
        await task.accepted(task.native.inputs[0]!.inputIds[0]!);
        const streamMessageId = 'claude-stream-m1';
        task.native.emit({ kind: 'message-delta', text: 'Once there was', streamMessageId });
        await vi.waitFor(() => expect(task.stored('Once there was')).toBe(1), { timeout: 5_000 });
        const { localId } = SessionTranscriptObservationInputSchema.parse(JSON.parse(task.sent('Once there was').at(-1)!));
        const { occurrenceId, current } = task.readRun()!.inputTurns!;
        await expect(task.fixture.bridge!.cancelCurrentTurn(task.runId, { occurrenceId: occurrenceId!, turnId: current!.turnId })).resolves.toMatchObject({ ok: true });
        await vi.waitFor(() => expect(task.readRun()?.inputTurns?.last).toMatchObject({ state: 'cancelled' }), { timeout: 10_000 });
        const record = { kind: 'transcript-message-committed', role: 'assistant', messageId: 'm1', text: 'Once there was', streamMessageId } as const;
        task.native.emit(record);
        task.native.emit(record);
        // The row has the Agent's name for it now, so a later start finds the answer already told.
        await vi.waitFor(() => expect(task.sent('Once there was').at(-1)).toContain('"sourceMessageId":"m1"'), { timeout: 5_000 });
        expect(SessionTranscriptObservationInputSchema.parse(JSON.parse(task.sent('Once there was').at(-1)!)).localId).toBe(localId);
        expect(task.stored('Once there was')).toBe(1);
    });
});

it('writes the answer of a one-off Run once when its caller only waits for the reply', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ ioMode: 'request_response' }, async task => {
        task.native.emit({ kind: 'message-delta', text: 'I read them all.' });
        task.native.complete(`\n${answer('Tidied the notes.')}`);
        await task.waitForEnd();
        expect(task.shownLive('I read them all.')).toBe(false);
        expect(task.stored('Tidied the notes.')).toBeGreaterThan(0);
    });
});

it.each([
    { end: 'Stop', intent: 'agent', ioMode: 'request_response' }, { end: 'Stop', intent: 'delegate', ioMode: 'request_response' },
    { end: 'turn failure', intent: 'agent', ioMode: 'request_response' },
    { end: 'Stop', intent: 'agent', ioMode: 'streaming' },
] as const)('keeps the text so far of a one-off "$intent" Run once after $end ($ioMode)', { timeout: 90_000 }, async ({ end, intent, ioMode }) => {
    await withHandedOffTask({ ioMode, ...(intent === 'agent' ? { first: { intent, instructions: 'Check the notes.', intentInput: {} } } : {}) }, async task => {
        task.native.emit({ kind: 'message-delta', text: 'I read the first' });
        task.native.emit({ kind: 'message-delta', text: ' of them' });
        if (end === 'Stop') await task.fixture.bridge!.stop(task.runId);
        else task.native.fail();
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: end === 'Stop' ? 'cancelled' : 'failed' });
        expect(task.stored('I read the first of them')).toBe(1);
        expect(task.sent('I read the first of them')[0]).toContain(`"sidechainId":"${task.sidechainId}"`);
    });
});

it('shows no half answer of a one-off Run that owes a fixed form when it is stopped', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ ioMode: 'request_response', first: { intent: 'agent', instructions: 'Repair the issue.', intentInput: {
        resultSchema: { type: 'object', properties: { fixed: { type: 'boolean' } }, required: ['fixed'], additionalProperties: false } } } }, async task => {
        task.native.emit({ kind: 'message-delta', text: '{"fixed":' });
        await task.fixture.bridge!.stop(task.runId);
        await task.waitForEnd();
        expect(task.sent(JSON.stringify('{"fixed":').slice(1, -1))).toEqual([]);
    });
});

it('handles waiting messages in order after the current turn, before the task counts as finished', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await task.send('mention the fix');
        await task.send('keep it short');
        // Both still wait in the person's queue, where they can be read, edited or withdrawn.
        expect(await task.rows()).toMatchObject([{ localId: 'mention the fix', deliveryStatus: { status: 'queued' } },
            { localId: 'keep it short', deliveryStatus: { status: 'queued' } }]);
        expect(task.native.inputs).toHaveLength(1);

        task.native.complete(answer('First draft.'));
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['mention the fix'],
            input: { text: expect.stringContaining('mention the fix') } });
        expect(task.readRun()).toMatchObject({ status: 'running' });
        await task.accepted('mention the fix');

        task.native.complete(answer('Second draft.'));
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(3), { timeout: 10_000 });
        expect(task.native.inputs[2]).toMatchObject({ inputIds: ['keep it short'] });
        await task.accepted('keep it short');

        task.native.complete(answer('Short draft.'));
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: 'succeeded' });
        expect(task.fixture.bridge!.get(task.runId)).toMatchObject({ summary: 'Short draft.' });
        // The result stays the Agent's own; no further turn was spent on repairing its form.
        expect(task.native.inputs).toHaveLength(3);
        expect(await task.rows()).toEqual([]);
    });
});

it.each(['reject', 'lose_before_save', 'lose_ack', 'reject_marker', 'stop', 'refuse_save'] as const)(
    'keeps a buffered reply in its own Run when the Home save hits %s',
    { timeout: 90_000 },
    async scenario => {
        const reply = 'The checked links are in order.';
        const attemptedLocalIds: string[] = [];
        let failedMarker: string | undefined;
        const failed = Promise.withResolvers<void>();
        let cut = false;
        await withHandedOffTask({
            ioMode: 'request_response',
            transcriptSaveFault: rows => {
                const row = rows.find(row => row.messageRole === 'agent' && JSON.stringify(row.content).includes(reply));
                if (row) attemptedLocalIds.push(row.localId);
                const marker = attemptedLocalIds.length > 0 && rows.find(row => row.localId.endsWith(':task_complete'));
                if (cut || (scenario === 'reject_marker' ? !marker : !row)) return;
                if (marker) failedMarker = marker.localId;
                cut = scenario !== 'refuse_save';
                failed.resolve();
                if (scenario === 'stop') return 'lose_before_save';
                return scenario === 'lose_ack' || scenario === 'lose_before_save' ? scenario : 'reject';
            },
        }, async task => {
            await task.send('check the links');
            task.native.complete(answer('First draft.'));
            await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
            await task.accepted('check the links');
            await task.send('add a heading');
            task.native.complete(answer(reply));
            await failed.promise;

            if (scenario === 'stop') {
                await task.fixture.bridge!.stop(task.runId);
            } else {
                await vi.waitFor(() => expect(task.native.inputs.length === 3 || !isExecutionRunActive(task.readRun())).toBe(true),
                    { timeout: 15_000 });
            }
            const continued = task.native.inputs.length === 3;
            if (continued) {
                await task.accepted('add a heading');
                task.native.complete(answer('Heading added.'));
            }
            await task.waitForEnd();
            const reopened = ExecutionRunGetResponseSchema.parse(await task.fixture.rpc.invokeLocal(
                SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId: task.runId }, { verifiedPeerAuthority: 'present_user' }));
            expect(reopened).toMatchObject({ run: { status: 'succeeded' },
                latestToolResult: { summary: continued ? 'Heading added.' : reply } });
            if (scenario === 'refuse_save') {
                expect(reopened).toMatchObject({ run: { error: { code: 'execution_run_transcript_custody_unavailable' } } });
            }
            await vi.waitFor(async () => {
                const session = await fetch(`${task.fixture.serverHttpBaseUrl}/v1/sessions/${task.fixture.session.sessionId}/messages`,
                    { headers: { authorization: `Bearer ${task.fixture.credentials.token}`, [OTHER_DEVICE_HEADER]: '1' } });
                expect(session.status).toBe(200);
                const { messages } = await session.json();
                const rows = messages as ReadonlyArray<Readonly<{ localId: string; messageRole: string; content: unknown }>>;
                const replies = rows.filter(row => row.messageRole === 'agent' && JSON.stringify(row.content).includes(reply));
                expect(replies).toEqual(scenario === 'refuse_save' ? []
                    : [expect.objectContaining({ sidechainId: task.sidechainId, localId: attemptedLocalIds[0] })]);
                if (failedMarker) expect(rows).toContainEqual(expect.objectContaining({ localId: failedMarker, sidechainId: task.sidechainId }));
            }, { timeout: 10_000 });
            expect(new Set(attemptedLocalIds).size).toBe(1);
            if (scenario === 'lose_ack' || scenario === 'lose_before_save' || scenario === 'reject') {
                expect(attemptedLocalIds).toHaveLength(2);
            }
            if (scenario === 'lose_ack' || scenario === 'lose_before_save') expect(continued).toBe(true);
            if (scenario === 'stop' || scenario === 'refuse_save') expect(continued).toBe(false);
        });
    },
);

it('waits for the added turn when the Agent acknowledges delivery before emitting acceptance', { timeout: 90_000 }, async () => {
    let acceptFollowUp: (() => void) | undefined;
    await withHandedOffTask({ scheduleAcceptance: (input, accept) => {
        if (input.inputIds.includes('mention the fix')) acceptFollowUp = accept;
        else accept();
    } }, async task => {
        await task.send('mention the fix');
        task.native.complete(answer('First draft.'));
        await task.native.waitForInputs(2);
        // The Agent has acknowledged the command but has supplied no user anchor or output for it yet.
        await vi.waitFor(() => expect(task.readRun()).toMatchObject({ status: 'running', turnInFlight: true }));
        acceptFollowUp!();
        await task.accepted('mention the fix');
        task.native.complete(answer('The fix is mentioned.'));
        await task.waitForEnd();
        expect(task.fixture.bridge!.get(task.runId)).toMatchObject({ status: 'succeeded', summary: 'The fix is mentioned.' });
    });
});

it.each(['steer_if_active', 'steer_now'] as const)('gives an added message to the working Agent (%s)', { timeout: 90_000 }, async action => {
    await withHandedOffTask({ steer: true }, async task => {
        await task.send('also check the links', action);
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['also check the links'], delivery: { kind: 'steer' } });
        await task.accepted('also check the links');
        task.native.complete(answer('Links checked.'));
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: 'succeeded' });
        expect(task.native.inputs).toHaveLength(2);
    });
});

it('lets an added message wait when the Agent cannot take it while working', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await task.send('also check the links', 'steer_if_active');
        expect(await task.rows()).toMatchObject([{ deliveryStatus: { status: 'queued' } }]);
        task.native.complete(answer('First draft.'));
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['also check the links'], delivery: { kind: 'newTurn' } });
        await task.accepted('also check the links');
        task.native.complete(answer('Links checked.'));
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: 'succeeded' });
    });
});

it('refuses "Steer now" with its reason when the Agent cannot take it while working', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await task.send('also check the links', 'steer_now');
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'also check the links',
            deliveryStatus: { status: 'blocked', reason: 'steering_unavailable' } }]), { timeout: 10_000 });
        task.native.complete(answer('First draft.'));
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: 'succeeded' });
        expect(task.native.inputs).toHaveLength(1);
    });
});

it('gives an added message its own turn when the Agent works for somebody else', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ steer: true, startedBy: 'bob' }, async task => {
        await task.send('also check the links', 'steer_if_active');
        // Taken from the queue, whether or not the Agent has refused it already.
        await vi.waitFor(async () => expect(await task.rows()).not.toMatchObject([{ requestedAction: { kind: 'steer_if_active' }, deliveryStatus: { status: 'queued' } }]));
        expect(task.native.inputs).toHaveLength(1);
        task.native.complete(answer('First draft.'));
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['also check the links'], delivery: { kind: 'newTurn' } });
        await task.accepted('also check the links');
        task.native.complete(answer('Links checked.'));
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: 'succeeded' });
        expect(await task.rows()).toEqual([]);
    });
});

it('refuses an explicit steer when the working turn belongs to somebody else', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ steer: true, startedBy: 'bob' }, async task => {
        await task.send('also check the links', 'steer_now');
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'also check the links',
            deliveryStatus: { status: 'blocked' } }]), { timeout: 10_000 });
        task.native.complete(answer('First draft.'));
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: 'succeeded' });
        expect(task.native.inputs).toHaveLength(1);
    });
});

it.each([false, true])('preserves the provider refusal when the catalog scope is unavailable (kept: %s)', { timeout: 90_000 }, async kept => {
    const provider = { connectionId: 'pc_router', modelId: 'nope/nope-model', endpointUrl: 'https://router.example/v1' };
    await withHandedOffTask({ kept, provider }, async task => {
        const machineId = task.fixture.requesterWorkAttributionV1.machineId;
        await createProviderRuntimeStateStore({ happyHomeDir: configuration.happyHomeDir, machineId }).update(state => ({ ...state, catalogs: [{
            key: { machineId, connectionId: ProviderConnectionIdSchema.parse(provider.connectionId), catalogFingerprint: 'catalog:v1:a',
                observationAuthorizationFingerprint: 'observation-authorization:v1:a' },
            sourceEndpointUrl: provider.endpointUrl,
            state: { catalogObservationId: 'a', snapshot: { models: [{ id: 'real/model', name: 'Real' }], observedAt: 10, stale: false }, staleProbeModels: [] },
            lastAccessedAt: 11 }] }));
        task.native.fail({ code: 'fixture_provider_failed', severity: 'error', details: { failureCause: { phase: 'turn',
            failureReason: 'unclassified_provider_error', httpStatus: 400, providerErrorMessage: 'nope/nope-model is not a valid model ID' } } });
        await vi.waitFor(() => expect(kept ? task.readRun()?.inputTurns?.last?.error : task.readRun()?.error).toMatchObject({
            runtimeIssueV1: { failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', httpStatus: 400,
                providerErrorMessage: 'nope/nope-model is not a valid model ID' } } }),
        { timeout: 10_000 });
    });
});

it('tells beside a waiting message that the limit ended the task, as the task itself does', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await task.send('also check the links');
        expect(await task.rows()).toMatchObject([{ deliveryStatus: { status: 'queued' } }]);
        task.native.fail({ code: 'provider_usage_exhausted', severity: 'error', details: { runtimeAuthClassification: { kind: 'usage_limit',
            serviceId: 'openai-codex', quotaScope: 'account', source: 'structured_provider_error', resetsAtMs: 42_000 } } });
        await task.waitForEnd();
        const shown = task.readRun()?.error?.runtimeIssueV1;
        expect(shown).toMatchObject({ source: 'usage_limit', usageLimit: { resetAtMs: 42_000 } });
        const cause = { code: shown?.code, source: shown?.source, usageLimit: { resetAtMs: 42_000 } };
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'also check the links',
            deliveryStatus: { status: 'blocked', reason: 'session_input_target_unavailable', runtimeIssueV1: cause } }]), { timeout: 10_000 });
        // Nothing goes out again by itself.
        expect(task.native.inputs).toHaveLength(1);
    });
});

it.each(['Stop', 'turn failure'] as const)('returns a refused implicit steer as not sent after %s', { timeout: 90_000 }, async end => {
    let reportRefusal!: () => void;
    const refused = new Promise<void>(resolve => { reportRefusal = resolve; });
    await withHandedOffTask({ steer: true, onSteerRefused: reportRefusal }, async task => {
        await task.send('also check the links', 'steer_if_active');
        await refused;
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'also check the links', deliveryStatus: { status: 'queued' } }]));
        if (end === 'Stop') await task.fixture.bridge!.stop(task.runId);
        else task.native.fail();
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: end === 'Stop' ? 'cancelled' : 'failed' });
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'also check the links',
            deliveryStatus: { status: 'blocked', reason: 'session_input_target_unavailable' } }]), { timeout: 10_000 });
        expect(task.native.inputs).toHaveLength(1);
    });
});

it('stops the turn for a message that must go now', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await task.send('later please');
        await task.send('wrong file, use the changelog', 'send_now');
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['wrong file, use the changelog'], delivery: { kind: 'newTurn' },
            input: { text: expect.stringContaining('wrong file, use the changelog') } });
        await task.accepted('wrong file, use the changelog');
        expect(await task.rows()).toMatchObject([{ localId: 'later please', deliveryStatus: { status: 'queued' } }]);
        task.native.complete(answer('Changelog done.'));
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(3), { timeout: 10_000 });
        expect(task.native.inputs[2]).toMatchObject({ inputIds: ['later please'] });
        await task.accepted('later please');
        task.native.complete(answer('All done.'));
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status: 'succeeded' });
    });
});

it.each([['one task', false], ['a kept Run', true]] as const)('sends "Stop and send" past an added message the Agent could not take now (%s)', { timeout: 90_000 }, async (_shape, kept) => {
    let refusals = 0;
    await withHandedOffTask({ steer: true, kept, onSteerRefused: () => { refusals += 1; } }, async task => {
        await task.send('also check the links', 'steer_if_active');
        await vi.waitFor(() => expect(refusals).toBe(1), { timeout: 10_000 });
        await task.send('wrong file, use the changelog', 'send_now');
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['wrong file, use the changelog'], delivery: { kind: 'newTurn' } });
        await task.accepted('wrong file, use the changelog');
        // The added message still waits, where the person can edit or withdraw it.
        expect(await task.rows()).toMatchObject([{ localId: 'also check the links', deliveryStatus: { status: 'queued' } }]);

        task.native.complete(kept ? 'Changelog done.' : answer('Changelog done.'));
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(3), { timeout: 10_000 });
        expect(task.native.inputs[2]).toMatchObject({ inputIds: ['also check the links'], delivery: { kind: 'newTurn' } });
        await task.accepted('also check the links');
        task.native.complete(kept ? 'Links checked.' : answer('Links checked.'));
        if (!kept) await task.waitForEnd();
        await vi.waitFor(() => expect(task.readRun()).toMatchObject(kept ? { status: 'running', turnInFlight: false } : { status: 'succeeded' }));
        expect(task.native.inputs).toHaveLength(3);
        expect(refusals).toBe(1);
        if (kept) await vi.waitFor(() => expect([task.stored('Changelog done.'), task.stored('Links checked.')]).toEqual([1, 1]));
        expect(await task.rows()).toEqual([]);
    });
});

it.each([['one task', 'steer_if_active', false], ['a kept Run', 'steer_if_active', true], ['one task', 'enqueue', false], ['a kept Run', 'enqueue', true]] as const)(
    'sends "Stop and send" at once while the Agent has yet to answer the message before it (%s, %s)', { timeout: 90_000 }, async (_shape, action, kept) => {
        let answerFirst = () => {};
        const answered = new Promise<void>(resolve => { answerFirst = resolve; });
        await withHandedOffTask({ steer: true, kept, answerLate: text => text.includes('also check the links') && !text.includes('wrong file') ? answered : undefined }, async task => {
            await task.send('also check the links', action);
            if (action === 'enqueue') task.native.complete(answer('First draft.'));
            await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
            await task.accepted('also check the links');
            await task.send('wrong file, use the changelog', 'send_now');
            try {
                // The first message's turn ends for it at once, whatever the Agent still has to answer.
                await vi.waitFor(() => expect(task.readRun().inputTurns?.last).toMatchObject({ state: 'cancelled',
                    inputIds: expect.arrayContaining(['also check the links']) }), { timeout: 10_000 });
                // The host gives an Agent one new turn at a time, so after a new turn's command it waits for that answer.
                if (action === 'steer_if_active') await vi.waitFor(() => expect(task.native.inputs).toHaveLength(3), { timeout: 10_000 });
            } finally { answerFirst(); }
            await vi.waitFor(() => expect(task.native.inputs).toHaveLength(3), { timeout: 10_000 });
            expect(task.native.inputs[2]).toMatchObject({ inputIds: ['wrong file, use the changelog'], delivery: { kind: 'newTurn' } });
            await task.accepted('wrong file, use the changelog');
            expect(task.readRun()).toMatchObject({ status: 'running', turnInFlight: true });
            task.native.complete(answer('Changelog done.'));
            if (!kept) await task.waitForEnd();
            await vi.waitFor(() => expect(task.readRun()).toMatchObject(kept ? { status: 'running', turnInFlight: false } : { status: 'succeeded' }));
            expect(task.native.inputs).toHaveLength(3);
            expect(await task.rows()).toEqual([]);
        });
    });

it.each([['one task', false], ['a kept Run', true]] as const)('gives an added message its own turn when the turn ends while the Agent refuses it (%s)', { timeout: 90_000 }, async (_shape, kept) => {
    let endTurn = () => {};
    await withHandedOffTask({ steer: true, kept, onSteerRefused: () => endTurn() }, async task => {
        endTurn = () => task.native.complete(answer('First draft.'));
        await task.send('also check the links', 'steer_if_active');
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['also check the links'], delivery: { kind: 'newTurn' } });
        await task.accepted('also check the links');
        expect(task.readRun()).toMatchObject({ status: 'running' });
        task.native.complete(answer('Links checked.'));
        if (!kept) await task.waitForEnd();
        await vi.waitFor(() => expect(task.readRun()).toMatchObject(kept ? { status: 'running', turnInFlight: false } : { status: 'succeeded' }));
        expect(await task.rows()).toEqual([]);
    });
});

it('keeps a kept Run open when its turn ends while the Agent refuses "Steer now"', { timeout: 90_000 }, async () => {
    let endTurn = () => {};
    await withHandedOffTask({ steer: true, kept: true, onSteerRefused: () => endTurn() }, async task => {
        endTurn = () => task.native.complete(answer('First draft.'));
        await task.send('also check the links', 'steer_now');
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'also check the links',
            deliveryStatus: { status: 'blocked', reason: 'provider_rejected_before_acceptance' } }]), { timeout: 10_000 });
        await task.send('then the changelog');
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        await task.accepted('then the changelog');
        expect(task.readRun()).toMatchObject({ status: 'running' });
    });
});

it.each([
    { kept: false, end: 'answer', restart: false },
    { kept: true, end: 'answer', restart: false },
    { kept: true, end: 'failure', restart: false },
    { kept: true, end: 'stop', restart: false },
    { kept: true, end: 'answer', restart: true },
] as const)('settles the working turn ($end) after an unconfirmed added message (kept: $kept, restart: $restart)', { timeout: 90_000 }, async ({ kept, end, restart }) => {
    const added = 'Also check the links.';
    await withHandedOffTask({ steer: true, kept, ioMode: 'streaming', scheduleAcceptance: (input, accept, _reject, uncertain) => {
        if (input.delivery.kind === 'steer') uncertain({ code: 'input_delivery_unconfirmed', severity: 'error' });
        else accept();
    } }, async task => {
        if (restart) {
            task.native.complete('First draft.');
            await vi.waitFor(() => expect(task.readRun()).toMatchObject({ status: 'running', turnInFlight: false }));
            await task.reopen();
            await task.send('Review the first draft.');
            await task.accepted('Review the first draft.');
            expect(task.native.opens).toHaveLength(2);
            expect(task.native.opens[1]).toMatchObject({ kind: 'resume' });
        }
        task.native.emit({ kind: 'message-delta', text: kept ? 'Original answer' : '{"summary":"Original answer' });
        await task.send(added, 'steer_now');
        const uncertainRow = { localId: added, deliveryStatus: { status: 'blocked', reason: 'delivery_outcome_uncertain' } };
        await vi.waitFor(async () => expect(await task.rows()).toContainEqual(expect.objectContaining({
            ...uncertainRow, deliveryStatus: expect.objectContaining(uncertainRow.deliveryStatus),
        })), { timeout: 10_000 });
        if (end === 'answer') task.native.complete(kept ? '.' : '","deliverables":[]}');
        else if (end === 'failure') task.native.fail({ code: 'fixture_provider_failed', severity: 'error', message: 'The stream ended early.' });
        else await task.stopTurn();
        await vi.waitFor(() => {
            expect(task.readRun()).toMatchObject(kept ? { status: 'running', turnInFlight: false } : { status: 'succeeded' });
            expect(task.storedAnswers()).toContainEqual(expect.stringContaining('Original answer'));
            if (end !== 'answer') expect(task.stored(end === 'failure' ? 'turn_failed' : 'turn_cancelled')).toBe(1);
        }, { timeout: 10_000 });
        if (!kept) await task.waitForEnd();
        expect(await task.rows()).toMatchObject([uncertainRow]);
        expect(task.native.inputs).toHaveLength(restart ? 3 : 2);
    });
});

it('stores a provider report after a resting Run refuses a message', { timeout: 90_000 }, async () => {
    const refused = 'Try this model.';
    await withHandedOffTask({ kept: true, ioMode: 'streaming', scheduleAcceptance: (input, accept, reject) => {
        if (input.inputIds.includes(refused)) reject({ code: 'provider_request_rejected', severity: 'error',
            message: 'This model is not enabled for you.' });
        else accept();
    } }, async task => {
        task.native.complete('Initial answer.');
        await vi.waitFor(() => {
            expect(task.readRun()).toMatchObject({ status: 'running', turnInFlight: false });
            expect(task.stored('Initial answer.')).toBe(1);
        });
        await task.send(refused);
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{
            localId: refused, deliveryStatus: { status: 'blocked', reason: 'provider_unavailable_before_acceptance' },
        }]));
        task.native.report('Background report.');
        await vi.waitFor(() => expect(task.stored('Background report.')).toBe(1), { timeout: 10_000 });
        await task.send('Continue with the current model.', 'send_now');
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(3), { timeout: 10_000 });
        await task.accepted('Continue with the current model.');
        task.native.complete('Continued.');
        await vi.waitFor(() => expect(task.stored('Continued.')).toBe(1));
    });
});

it('refuses a message to a finished task where the person sees it', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        task.native.complete(answer('Done.'));
        await task.waitForEnd();
        await task.send('one more thing');
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'one more thing',
            deliveryStatus: { status: 'blocked', reason: 'session_input_target_unavailable' } }]), { timeout: 10_000 });
        expect(task.native.inputs).toHaveLength(1);
        expect(resolveExecutionRunInteractionAffordances(task.readRun())).toMatchObject({ canSend: false });
    });
});

it('tells an App that is already open that the started task takes messages', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await vi.waitFor(() => expect(resolveExecutionRunInteractionAffordances(task.readRun())).toMatchObject({ canSend: true }));
        expect(resolveExecutionRunInteractionAffordances(task.published.at(-1)!)).toMatchObject({ canSend: true });
    });
});

it.each([
    { intent: 'agent', ioMode: 'request_response' }, { intent: 'delegate', ioMode: 'request_response' },
    { intent: 'agent', ioMode: 'streaming' }, { intent: 'delegate', ioMode: 'streaming' },
] as const)('keeps every answer of a one-off "$intent" Run on its page when a waiting message follows ($ioMode)', { timeout: 90_000 }, async ({ intent, ioMode }) => {
    const reply = intent === 'delegate' ? answer : (text: string) => text;
    await withHandedOffTask({ ioMode, ...(intent === 'agent' ? { first: { intent, instructions: 'Check the notes.', intentInput: {} } } : {}) }, async task => {
        await task.send('also check the links');
        task.native.complete(reply('First draft.'));
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        await task.accepted('also check the links');
        task.native.complete(reply('Links checked.'));
        await task.waitForEnd();
        const page = () => ['First draft.', 'Links checked.'].map(text => task.storedAnswers().filter(row => row.includes(text)).length);
        await vi.waitFor(() => expect(page()).toEqual([1, 1]), { timeout: 5_000 });
        const rows = task.storedAnswers();
        expect(rows.findIndex(row => row.includes('First draft.'))).toBeLessThan(rows.findIndex(row => row.includes('Links checked.')));
        for (const row of rows) expect(row).toContain(`"sidechainId":"${task.sidechainId}"`);
    });
});

it.each(['request_response', 'streaming'] as const)('keeps the text so far of a one-off Run that "Stop and send" ends (%s)', { timeout: 90_000 }, async ioMode => {
    await withHandedOffTask({ ioMode }, async task => {
        task.native.emit({ kind: 'message-delta', text: 'I read the first of them' });
        await task.send('wrong file, use the changelog', 'send_now');
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        await task.accepted('wrong file, use the changelog');
        task.native.complete(answer('Changelog done.'));
        await task.waitForEnd();
        await vi.waitFor(() => expect(task.storedAnswers().filter(row => row.includes('I read the first of them'))).toHaveLength(1), { timeout: 5_000 });
    });
});

it.each(['before', 'while'] as const)('answers a message sent %s the computer has lost its Home, though the first answer ends meanwhile', { timeout: 180_000 }, async sent => {
    await withHandedOffTask({}, async task => {
        if (sent === 'before') await task.send('also check the links');
        const reconnect = task.fixture.loseHome();
        if (sent === 'while') await task.send('also check the links');
        task.native.complete(answer('First draft.'));
        await new Promise(resolve => setTimeout(resolve, 3_000));
        expect(task.readRun()).toMatchObject({ status: 'running' });
        expect(task.native.inputs).toHaveLength(1);
        reconnect();
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 90_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['also check the links'] });
        // The Run is not over while the Agent works on the message.
        await new Promise(resolve => setTimeout(resolve, 2_000));
        expect(task.readRun()).toMatchObject({ status: 'running' });
        await task.accepted('also check the links');
        task.native.complete(answer('Links checked.'));
        await task.waitForEnd();
        expect(task.fixture.bridge!.get(task.runId)).toMatchObject({ status: 'succeeded', summary: 'Links checked.' });
        expect(await task.rows()).toEqual([]);
    });
});

it.each(['fails', 'is cancelled'] as const)('ends a kept Run when it is stopped in the moment its turn %s', { timeout: 90_000 }, async end => {
    await withHandedOffTask({ kept: true }, async task => {
        const { occurrenceId, current } = task.readRun()!.inputTurns!;
        const { controllers } = task.fixture.bridge as unknown as { controllers: Map<string, ExecutionRunBackendController> };
        const controller = controllers.get(task.runId)!;
        expect(await controller.pendingInputAcceptance).toBe('accepted');
        // Stop arrives with the turn's end, while that end is still being written.
        const stopped = new Promise<Awaited<ReturnType<ExecutionRunHostBridge['stop']>>>((resolve, reject) => {
            controller.backend.subscribeRuntimeEvents!(event => {
                if (event.kind === 'turn-failed' || event.kind === 'turn-cancelled') task.fixture.bridge!.stop(task.runId).then(resolve, reject);
            });
        });
        if (end === 'fails') task.native.fail({ code: 'fixture_provider_failed', severity: 'error', message: 'The Provider broke off.' });
        else await task.fixture.bridge!.cancelCurrentTurn(task.runId, { occurrenceId: occurrenceId!, turnId: current!.turnId });
        await expect(stopped).resolves.toMatchObject({ ok: true, status: 'cancelled' });
        expect(task.readRun()).toMatchObject({ status: 'cancelled' });
        const marker = end === 'fails' ? '"turn_failed"' : '"turn_cancelled"';
        await vi.waitFor(() => expect(task.sent(marker)).not.toEqual([]), { timeout: 10_000 });
    });
});

it('lets a kept Run end with its answer when the Home refused this computer before it confirmed the message', { timeout: 90_000 }, async () => {
    let take = () => {};
    await withHandedOffTask({ kept: true, first: { intent: 'agent', instructions: 'Check the links.', intentInput: {} },
        scheduleAcceptance: (_input, accept) => { take = accept; } }, async task => {
        const refused = new Promise<void>(resolve => {
            task.fixture.session.subscribeToSessionConnectionState(state => { if (state.phase === 'auth_failed') resolve(); });
        });
        task.fixture.refuseSignIn();
        await refused;
        // The Agent takes the message now; no Home will ever confirm that.
        take();
        task.native.complete('Links checked.');
        await vi.waitFor(() => expect(isExecutionRunActive(task.published.at(-1)!)).toBe(false), { timeout: 15_000 });
        expect(task.readRun()?.inputTurns?.last).toMatchObject({ state: 'completed' });
        expect(task.readRun()).toMatchObject({ status: 'running' });
        // The answer waits on this computer for the next sign-in.
        expect(await readFile(resolveSessionClientDurableMutationOutboxPath(task.fixture.session.sessionId), 'utf8')).toContain('Links checked.');
    });
});

it.each([{ kept: false }, { kept: true }])('lets a working Run (kept: $kept) end with its answer after the Home refused this computer\'s sign-in for good', { timeout: 90_000 }, async ({ kept }) => {
    await withHandedOffTask(kept ? { kept, first: { intent: 'agent', instructions: 'Check the links.', intentInput: { input: {},
        resultSchema: { type: 'object', properties: { checked: { type: 'boolean' } }, required: ['checked'], additionalProperties: false } } } } : {}, async task => {
        if (kept) await task.accepted(task.native.inputs[0]!.inputIds[0]!);
        // What the Session host reads to know whether a Run still works.
        const isWorking = () => isExecutionRunActive(task.published.at(-1)!);
        const refused = new Promise<void>(resolve => {
            task.fixture.session.subscribeToSessionConnectionState(state => { if (state.phase === 'auth_failed') resolve(); });
        });
        task.fixture.refuseSignIn();
        await refused;
        expect(isWorking()).toBe(true);
        task.native.complete(kept ? '{"checked":true}' : answer('Links checked.'));
        await vi.waitFor(() => expect(isWorking()).toBe(false), { timeout: 30_000 });
        if (kept) expect(task.readRun()?.inputTurns?.last).toMatchObject({ state: 'completed', result: { kind: 'json', value: { checked: true } } });
        else expect(task.fixture.bridge!.get(task.runId)).toMatchObject({ status: 'succeeded', summary: 'Links checked.' });
    });
});

it('answers a message when the connection broke while the Home handed it out, though the first answer had ended', { timeout: 180_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await task.send('also check the links');
        const reconnect = task.fixture.loseHome('onClaim');
        task.native.complete(answer('First draft.'));
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ deliveryStatus: { status: 'delivering' } }]));
        reconnect();
        // The Home hands the same message out again.
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 90_000 });
        expect(task.native.inputs[1]).toMatchObject({ inputIds: ['also check the links'] });
        await task.accepted('also check the links');
        task.native.complete(answer('Links checked.'));
        await task.waitForEnd();
        expect(task.fixture.bridge!.get(task.runId)).toMatchObject({ status: 'succeeded', summary: 'Links checked.' });
        expect(await task.rows()).toEqual([]);
    });
});

it.each([
    { cut: 'before the Home handed it out', when: undefined },
    { cut: 'while the Home handed it out', when: 'onClaim' as const },
])('gives a message back once the Home answers again, when the task was stopped meanwhile (cut $cut)', { timeout: 180_000 }, async ({ when }) => {
    await withHandedOffTask({}, async task => {
        await task.send('also check the links');
        const reconnect = task.fixture.loseHome(when);
        if (when) {
            task.native.complete(answer('First draft.'));
            await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ deliveryStatus: { status: 'delivering' } }]));
        }
        await task.fixture.bridge!.stop(task.runId);
        // The Agent had finished its answer before the cut that comes while the Home hands the message out.
        await vi.waitFor(() => expect(task.readRun()).toMatchObject({ status: when ? 'succeeded' : 'cancelled' }), { timeout: 30_000 });
        reconnect();
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'also check the links',
            deliveryStatus: { status: 'blocked', reason: 'session_input_target_unavailable' } }]), { timeout: 90_000 });
        expect(task.native.inputs).toHaveLength(1);
    });
});

it('keeps the finished answer when this computer cannot store the last message\'s answer', { timeout: 90_000 }, async () => {
    await withHandedOffTask({}, async task => {
        await task.send('also check the links');
        task.native.complete(answer('First draft.'));
        await vi.waitFor(() => expect(task.native.inputs).toHaveLength(2), { timeout: 10_000 });
        await task.accepted('also check the links');
        const path = resolveSessionClientDurableMutationOutboxPath(task.fixture.session.sessionId);
        // A folder in the outbox file's place refuses every write to it.
        await rename(path, `${path}.saved`).catch(() => undefined);
        await mkdir(path);
        try {
            task.native.complete(answer('Links checked.'));
            await task.waitForEnd();
        } finally {
            await rmdir(path);
        }
        expect(task.fixture.bridge!.get(task.runId)).toMatchObject({ status: 'succeeded', summary: 'Links checked.',
            error: { code: 'execution_run_transcript_custody_unavailable' } });
    });
});

it('ends a kept Run at Stop although this computer could not store its last answer', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ kept: true }, async task => {
        const path = resolveSessionClientDurableMutationOutboxPath(task.fixture.session.sessionId);
        await rename(path, `${path}.saved`).catch(() => undefined);
        await mkdir(path);
        try {
            task.native.complete('Links checked.');
            await vi.waitFor(() => expect(isExecutionRunActive(task.published.at(-1)!)).toBe(false), { timeout: 10_000 });
        } finally {
            await rmdir(path);
        }
        await expect(task.fixture.bridge!.stop(task.runId)).resolves.toMatchObject({ ok: true, status: 'cancelled' });
    });
});

it('leaves the Session running when a task fails while this computer cannot store anything', { timeout: 90_000 }, async () => {
    const escaped: unknown[] = [];
    const observe = (reason: unknown) => { escaped.push(reason); };
    await withHandedOffTask({}, async task => {
        const path = resolveSessionClientDurableMutationOutboxPath(task.fixture.session.sessionId);
        await rename(path, `${path}.saved`).catch(() => undefined);
        await mkdir(path);
        process.on('unhandledRejection', observe);
        try {
            task.native.fail();
            await task.waitForEnd();
            await new Promise(resolve => setTimeout(resolve, 200));
        } finally {
            process.off('unhandledRejection', observe);
            await rmdir(path);
        }
        expect(task.fixture.bridge!.get(task.runId)).toMatchObject({ status: 'failed' });
    });
    // An error nobody takes ends the whole Session.
    expect(escaped).toEqual([]);
});

it('offers no message box for a task that owes one fixed answer, and refuses a message at once', { timeout: 90_000 }, async () => {
    await withHandedOffTask({ resultContract: { kind: 'text' } }, async task => {
        expect(resolveExecutionRunInteractionAffordances(task.readRun())).toMatchObject({ canSend: false, canSteer: false });
        await task.send('one more thing');
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject([{ localId: 'one more thing',
            deliveryStatus: { status: 'blocked', reason: 'session_input_target_unavailable' } }]), { timeout: 10_000 });
        expect(task.readRun()).toMatchObject({ status: 'running' });
        expect(task.native.inputs).toHaveLength(1);
    });
});

it.each([
    { kept: false, end: 'Stop', status: 'cancelled' },
    { kept: true, end: 'Stop', status: 'cancelled' },
    { kept: true, end: 'process exit', status: 'failed' },
])('gives back waiting messages when a Run ends ($end, kept: $kept)', { timeout: 90_000 }, async ({ kept, end, status }) => {
    await withHandedOffTask({ kept }, async task => {
        if (end === 'process exit') {
            await task.accepted(task.native.inputs[0]!.inputIds[0]!);
            expect(task.readRun()).toMatchObject({ turnInFlight: true });
        }
        const messages = ['Check the links', 'Check the spelling'];
        for (const message of messages) await task.send(message);
        expect(await task.rows()).toMatchObject(messages.map(localId => ({ localId, deliveryStatus: { status: 'queued' } })));
        if (end === 'Stop') await task.fixture.bridge!.stop(task.runId);
        else task.native.end({ cause: 'processExited', retryable: true, diagnostic: { code: 'native_process_exited', severity: 'error' } });
        await task.waitForEnd();
        expect(task.readRun()).toMatchObject({ status });
        await vi.waitFor(async () => expect(await task.rows()).toMatchObject(messages.map(localId => ({ localId,
            deliveryStatus: { status: 'blocked', reason: 'session_input_target_unavailable' } }))), { timeout: 10_000 });
        expect(task.native.inputs).toHaveLength(1);
    });
});

it('gives back waiting messages when Stop ends a kept Run during Agent startup', { timeout: 90_000 }, async () => {
    const opening = Promise.withResolvers<void>();
    const opened = Promise.withResolvers<void>();
    await withHandedOffTask({ kept: true, beforeNativeOpen: () => { opening.resolve(); return opened.promise; } }, async task => {
        try {
            await opening.promise;
            const messages = ['Check the links', 'Check the spelling'];
            for (const message of messages) await task.send(message);
            expect(await task.rows()).toMatchObject(messages.map(localId => ({ localId, deliveryStatus: { status: 'queued' } })));
            await task.fixture.bridge!.stop(task.runId);
            expect(task.readRun()).toMatchObject({ status: 'cancelled' });
            await vi.waitFor(async () => expect(await task.rows()).toMatchObject(messages.map(localId => ({ localId,
                deliveryStatus: { status: 'blocked', reason: 'session_input_target_unavailable' } }))), { timeout: 10_000 });
            expect(task.native.inputs).toHaveLength(0);
        } finally {
            opened.resolve();
        }
    });
});
