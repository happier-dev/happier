import { describeToolPermissionRefusalV1 } from '@happier-dev/protocol/actions/actionRefusalDiagnostic';
import { executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionTranscriptObservationInputSchema } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { normalizeRawMessage, type NormalizedMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { describe, expect, it, vi } from 'vitest';

import { withAdmittedSessionRun } from '@/agent/runtime/bridges/executionRun/testkit/admittedSessionRun.composed';
import { withKiloEngine } from './acp';
import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { canSteer, createRunParentSession, openSession, readAnswer, startRun } from './host';
import { withOpenCodeEngine } from './opencode';
import { withPiEngine } from './pi';
import claudeBackground from './recordings/claude-background.conversation.json';
import codexApproval from './recordings/codex-approval.conversation.json';
import type { SimulatedEngine, SimulatedVendor, WithSimulatedEngine } from './types';

const claudeSdk = vi.hoisted(() => ({ acknowledgePrompts: true }));
vi.mock('../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit', async importOriginal => {
    const actual = await importOriginal<typeof import('../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit')>();
    return { ...actual, createSdkExecFixture: () => actual.createSdkExecFixture({
        providerExitOwnership: 'direct', acknowledgePrompts: claudeSdk.acknowledgePrompts,
    }) };
});

const first = 'Start the work.';
const second = 'Check the first result.';
const third = 'Check the second result.';
const partial = 'This part was already written.';
const partialWithVendorEnd = `${partial}\n\nThe sample command finished.`;
const claudeReport = claudeBackground.steps[1]!.frames.flatMap(frame =>
    frame.type === 'assistant' ? frame.message.content.flatMap(block => block.type === 'text' ? [block.text] : []) : []);
const report = claudeReport[0]!;
const codexReportTurnId = 'background-report';
const messageChoices = ['wait for turn', 'add to turn', 'stop and send'] as const;
const choices = ['Stop', ...messageChoices] as const;
type Choice = (typeof choices)[number];
const surfaces = ['Session', 'background Run', 'Run in a Session'] as const;
type Surface = (typeof surfaces)[number];
type Turn = Readonly<{ state: string; result?: unknown; error?: { message: string } }>;
type ReportConversation = Readonly<{
    send(text: string, choice?: Exclude<Choice, 'Stop'>): Promise<void>;
    stop(): Promise<void>;
    readWorking(): boolean;
    readTurn(): Turn | undefined;
    readTexts?(): readonly string[];
    readReportTexts?(): readonly string[];
    readRefusals?(): readonly string[];
}>;
type Conversation = ReportConversation & Readonly<{
    readOpenAsks(): number;
    approve(): Promise<void>;
    readStream?(): string;
}>;

type RunPermissionMode = NonNullable<NonNullable<Parameters<typeof startRun>[2]>['permissionMode']>;

async function withConversation(
    surface: Surface,
    engine: SimulatedEngine,
    run: (conversation: Conversation) => Promise<void>,
    bounded = false,
    permissionMode?: RunPermissionMode,
    workflowRunId?: string,
) {
    let streamed = '';
    const conversation = surface === 'Session'
        ? await openSession(engine, first)
        : await startRun(engine, first, {
            ...(bounded ? { bounded: true } : {}),
            ...(permissionMode ? { permissionMode } : {}),
            ...(workflowRunId ? { workflowRunId, withoutApprovalTarget: true } : {}),
            ...(surface === 'Run in a Session' ? { attached: createRunParentSession(engine) } : {}),
            observeMessage(message) {
                if (message.type === 'model-output') streamed += message.textDelta ?? '';
            },
        });
    try {
        await run({
            send: (text, choice) => choice ? conversation.sendWhileBusy(text, choice) : conversation.send(text),
            stop: conversation.stop,
            readWorking: () => conversation.working,
            readOpenAsks: () => conversation.openAsks,
            approve: () => conversation.answer('approved'),
            readTurn() {
                if ('readRun' in conversation) return conversation.readRun()?.inputTurns?.last;
                const outcome = conversation.readOutcomes().at(-1);
                return outcome && { state: outcome.status };
            },
            ...(surface !== 'background Run' ? {
                readTexts() {
                    const { rows, agentState } = 'readTranscriptSources' in conversation
                        ? conversation.readTranscriptSources() : conversation.readRunTranscriptSources();
                    const state = createReducer();
                    reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
                    return [...state.messages.values()]
                        .flatMap(row => row.text === null ? [] : [row.text]);
                },
            } : {}),
            ...('readRefusals' in conversation ? { readRefusals: conversation.readRefusals } : {}),
            ...(surface !== 'Session' ? { readStream: () => streamed } : {}),
            ...('readRunTranscriptSources' in conversation && surface === 'background Run' ? {
                readReportTexts() {
                    const { rows, agentState } = conversation.readRunTranscriptSources();
                    const view = createReducer();
                    reducer(view, rows, agentState, [], { mainHistoryStartLoaded: true });
                    return [...view.messages.values()].flatMap(row => row.text === null ? [] : [row.text]);
                },
            } : {}),
        });
    } finally {
        await conversation.dispose();
    }
}

const waiting = { timeout: 5000 };
const prompts = (vendor: SimulatedVendor, ...inputs: string[]) =>
    vi.waitFor(() => expect(vendor.prompts.map(row => row.text)).toEqual(inputs.map(text => expect.stringContaining(text))), waiting, { timeout: 15_000 });

async function finishAnswer(vendor: SimulatedVendor, conversation: ReportConversation, answer: string) {
    await vendor.say(answer);
    await vendor.finishTurn();
    await vi.waitFor(() => {
        expect(conversation.readWorking()).toBe(false);
        expect(conversation.readTurn()?.state).toBe('completed');
        if (conversation.readTexts) expect(conversation.readTexts().filter(text => text.includes(answer))).toEqual([answer]);
        else expect(conversation.readTurn()?.result).toEqual({ kind: 'text', value: answer });
    }, waiting);
}

async function beginReport(vendor: SimulatedVendor, agent: string, withText = true) {
    if (agent === 'Claude') {
        const { frames } = claudeBackground.steps[1]!;
        await vendor.replay!(frames.filter(frame => frame.type === 'system' && frame.subtype === 'task_notification'));
        await vendor.say(report);
        return () => vendor.replay!(frames.filter(frame => frame.type === 'result'));
    }
    // The autonomous Codex notification order captured by the evening audit's probe.
    const turnId = codexReportTurnId;
    await vendor.replay!([
        { method: 'turn/started', params: { threadId: '$conversation', turn: { id: turnId, status: 'inProgress' } } },
        ...(withText ? [{ method: 'item/agentMessage/delta', params: { threadId: '$conversation', turnId, itemId: 'report', delta: report } }] : []),
    ]);
    return () => vendor.replay!([
        { method: 'turn/completed', params: { threadId: '$conversation', turn: { id: turnId, status: 'completed' } } },
    ]);
}

const engines: ReadonlyArray<readonly [string, WithSimulatedEngine]> = [
    ['Codex', withCodexEngine], ['Claude', withClaudeEngine], ['OpenCode', withOpenCodeEngine], ['Pi', withPiEngine], ['Kilo', withKiloEngine],
];

describe.each(surfaces)('%s', surface => {
    describe.each(engines.filter(([agent]) => surface !== 'Run in a Session' || agent === 'Codex'))('%s', (agent, withEngine) => {
        const reports = agent === 'Codex' || agent === 'Claude';
        function active(run: (conversation: Conversation, vendor: SimulatedVendor, engine: SimulatedEngine) => Promise<void>, bounded = false) {
            return withEngine(engine => withConversation(surface, engine, async conversation => {
                await prompts(engine.vendor, first);
                await vi.waitFor(() => expect(conversation.readWorking()).toBe(true), waiting, { timeout: 15_000 });
                await run(conversation, engine.vendor, engine);
            }, bounded));
        }

        it('stops while an approval is open and answers the next message', () => active(async (conversation, vendor) => {
            const approval = vendor.askForTool({ name: 'Bash', input: { command: 'printf approved' } });
            void approval.catch(() => undefined);
            await vi.waitFor(() => expect(conversation.readOpenAsks()).toBe(1), waiting, { timeout: 15_000 });
            await conversation.stop();
            await vi.waitFor(() => {
                expect(conversation.readWorking()).toBe(false);
                expect(conversation.readOpenAsks()).toBe(0);
            }, waiting);
            expect(vendor.stops).toBe(1);
            await conversation.send(second);
            await prompts(vendor, first, second);
            await finishAnswer(vendor, conversation, 'Answer after the approval was stopped.');
            await prompts(vendor, first, second);
        }));

        if (agent === 'Codex' || agent === 'Claude') for (const choice of messageChoices) {
            it(`answers once when a message arrives at an open approval and the person chooses ${choice}`, () => active(async (conversation, vendor, engine) => {
                const approval = vendor.askForTool({ name: 'Bash', input: { command: 'printf approved' } });
                void approval.catch(() => undefined);
                await vi.waitFor(() => expect(conversation.readOpenAsks()).toBe(1), waiting, { timeout: 15_000 });
                const send = conversation.send(second, choice);
                void send.catch(() => undefined);
                const joinsTurn = choice === 'add to turn' && await canSteer(engine);
                if (choice !== 'stop and send') {
                    expect(conversation.readOpenAsks()).toBe(1);
                    await conversation.approve();
                    expect(await approval).toBe('allowed');
                    if (joinsTurn) {
                        await vi.waitFor(() => expect(vendor.steers).toEqual([expect.stringContaining(second)]), waiting, { timeout: 15_000 });
                    } else {
                        await prompts(vendor, first);
                        await vendor.say('Answer to the original message.');
                        await vendor.finishTurn();
                    }
                }
                await send;
                await prompts(vendor, ...joinsTurn ? [first] : [first, second]);
                await finishAnswer(vendor, conversation, 'Answer to the overlapping message.');
                expect(conversation.readOpenAsks()).toBe(0);
                expect(vendor.stops).toBe(choice === 'stop and send' ? 1 : 0);
            }));
        }

        if (agent === 'Codex') {
            it('answers two waiting messages in order after one Stop', () => active(async (conversation, vendor) => {
                const queuedFirst = conversation.send(second, 'wait for turn');
                const queuedSecond = conversation.send(third, 'wait for turn');
                void Promise.allSettled([queuedFirst, queuedSecond]);
                await prompts(vendor, first);
                await conversation.stop();
                await prompts(vendor, first, second);
                await vendor.say('Answer to the first waiting message.');
                await vendor.finishTurn();
                await prompts(vendor, first, second, third);
                if (conversation.readTexts) await vi.waitFor(() =>
                    expect(conversation.readTexts!().filter(text => text.includes('Answer to the first waiting message.')))
                        .toEqual(['Answer to the first waiting message.']), waiting);
                await Promise.all([queuedFirst, queuedSecond]);
                await finishAnswer(vendor, conversation, 'Answer to the second waiting message.');
                expect(vendor.stops).toBe(1);
            }));
        }


        if (agent === 'Codex') {
            it('settles when Stop crosses the vendor’s successful end', () => active(async (conversation, vendor) => {
                await vendor.say(partial);
                if (surface === 'Session') await vi.waitFor(() => expect(conversation.readTexts!()).toContain(partial), waiting, { timeout: 15_000 });
                if (conversation.readStream) await vi.waitFor(() => expect(conversation.readStream!()).toContain(partial), waiting, { timeout: 15_000 });
                await vendor.replay!(codexApproval.steps.flatMap(step => step.frames).filter(frame => frame.method === 'turn/completed'), true);
                await conversation.stop();
                await vi.waitFor(() => {
                    expect(conversation.readWorking()).toBe(false);
                    const turn = conversation.readTurn();
                    // The vendor sends completion from inside the interrupt. Either can settle first.
                    expect(['completed', 'cancelled']).toContain(turn?.state);
                    if (surface === 'Session') {
                        const written = conversation.readTexts!().filter(text => text.includes(partial));
                        expect([[partial], [partialWithVendorEnd]]).toContainEqual(written);
                    } else {
                        expect([partial, partialWithVendorEnd].map(value => ({ kind: 'text', value }))).toContainEqual(turn?.result);
                    }
                }, waiting);
                expect(vendor.stops).toBe(1);
                await conversation.send(second);
                await prompts(vendor, first, second);
                await finishAnswer(vendor, conversation, 'Answer after the crossed Stop.');
            }));
        }

        if (reports && surface === 'background Run') {
            if (agent === 'Codex') it('keeps already written output when Stop cancels a response', () => active(async (conversation, vendor) => {
                await vendor.say(partial);
                await vi.waitFor(() => expect(conversation.readStream!()).toContain(partial), waiting, { timeout: 15_000 });
                await conversation.stop();
                await vi.waitFor(() => expect(conversation.readTurn()?.state).toBe('cancelled'), waiting, { timeout: 15_000 });
                expect(conversation.readTurn()?.result).toEqual({ kind: 'text', value: partial });
                expect(vendor.stops).toBe(1);
            }));

            it('settles as cancelled when Stop reaches a one-task Run', () => active(async (conversation, vendor) => {
                await conversation.stop();
                await vi.waitFor(() => expect(conversation.readWorking()).toBe(false), waiting, { timeout: 15_000 });
                expect(vendor.stops).toBe(1);
                expect(conversation.readTurn()?.state).toBe('cancelled');
            }, true));
        }
    });
});

type QueuedSessionRunConversation = ReportConversation & {
    readOpenAsks(): number;
    answer(answer: 'approved' | 'approved_for_session'): Promise<void>;
};

async function withQueuedSessionRun(
    engine: SimulatedEngine,
    run: (conversation: QueuedSessionRunConversation) => Promise<void>,
    options?: { permissionMode: RunPermissionMode; sharedEditor?: true },
) {
    const rows = new Map<string, NormalizedMessage>();
    await withAdmittedSessionRun({
        parentRuntime: true,
        directOwner: true,
        resume: true,
        verifiedRunPendingSender: 'authenticatedAccount',
        sessionHooks: engine.runtimeAuthority?.runtimeCapabilities.includes('sessionHooks'),
        toolExecution: engine.runtime.toolExecution,
        ...(options ? {
            parentMetadata: { permissionMode: executionRunPermissionIntentV1(options.permissionMode), permissionModeUpdatedAt: 1 },
        } : {}),
        ...(options?.sharedEditor ? {
            runPendingSender: 'shared editor',
            runPendingLimits: { permissionModes: ['read-only'], models: null },
        } : {}),
        observeTranscriptObservation(input) {
            const row = SessionTranscriptObservationInputSchema.parse(input);
            if (typeof row.content !== 'object' || row.content.t !== 'plain') return;
            const message = normalizeRawMessage(row.localId, row.localId, row.createdAt, row.content.v, {
                sidechainId: row.sidechainId ?? undefined,
            });
            if (message) rows.set(row.localId, message);
        },
        async run({ bridge, credentials, nativeOpen, rpc, requesterWorkAttributionV1, serverHttpBaseUrl, session, start }) {
            if (!bridge) throw new Error('Expected the Session Run host');
            nativeOpen.mockImplementation((request, context) => engine.runtime.sessions!.open({
                ...request, cwd: engine.cwd,
                launchEnvironment: { ...request.launchEnvironment, values: { ...engine.env } },
            }, { ...context, services: { ...context.services, ...engine.services } }));
            const { runId } = await start({
                instructions: '', runClass: 'long_lived', retentionPolicy: 'resumable',
                ...(options ? { permissionMode: options.permissionMode, cwd: engine.cwd } : {}),
            });
            const unsubscribe = session.subscribeExecutionRunPendingTarget(id => bridge.reconcilePendingExecutionRunTarget(id));
            const state = () => bridge.getPublic(runId);
            const conversation: QueuedSessionRunConversation = {
                async send(text, choice) {
                    const kind = choice === 'stop and send' ? 'send_now'
                        : choice === 'add to turn' ? 'steer_if_active' : 'enqueue';
                    const response = await fetch(`${serverHttpBaseUrl}/v2/sessions/${session.sessionId}/execution-runs/${runId}/pending`, {
                        method: 'POST',
                        headers: { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json' },
                        body: JSON.stringify({
                            v: 1, localId: text, targetMachineId: requesterWorkAttributionV1.machineId,
                            requestedAction: { v: 1, kind },
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text },
                                meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } },
                        }),
                    });
                    expect(response.status, await response.text()).toBe(200);
                },
                async stop() {
                    const turns = state()?.inputTurns;
                    const turn = turns?.current ?? turns?.last;
                    if (!turns || !turn) throw new Error('No Run turn to stop');
                    const result = await bridge.cancelCurrentTurn(runId, { occurrenceId: turns.occurrenceId, turnId: turn.turnId });
                    expect(result).toMatchObject({ ok: true });
                },
                readWorking: () => state()?.turnInFlight === true,
                readOpenAsks: () => state()?.attention?.requestIds.length ?? 0,
                async answer(answer) {
                    const { requestId, nativeChoice } = await readAnswer(() => session.getAgentStateSnapshot() ?? {}, answer);
                    expect(nativeChoice).toBeDefined();
                    const reply = await rpc.handleRequest({
                        method: `${session.sessionId}:${RPC_METHODS.SESSION_PERMISSION_RESPOND}`,
                        params: { id: requestId, nativeChoice },
                        callerAuthority: 'present_user',
                        authorization: {
                            kind: 'session.permission.respond',
                            sessionId: session.sessionId,
                            actor: { kind: 'accountUser', relationship: 'owner', accountId: requesterWorkAttributionV1.accountId },
                        },
                    });
                    expect(reply?.errorCode).toBeUndefined();
                },
                readTurn: () => state()?.inputTurns?.last,
                readTexts() {
                    const view = createReducer();
                    reducer(view, [...rows.values()], null, [], { mainHistoryStartLoaded: true });
                    const sidechainId = state()?.sidechainId;
                    return (sidechainId ? view.sidechains.get(sidechainId) ?? [] : [...view.messages.values()])
                        .flatMap(row => row.text === null ? [] : [row.text]);
                },
            };
            try {
                await conversation.send(first);
                if (options) await vi.waitFor(() => {
                    expect(nativeOpen.mock.calls.length, JSON.stringify(state()?.error)).toBeGreaterThan(0);
                    expect(engine.vendor.prompts.map(row => row.text), JSON.stringify({
                        status: state()?.status, error: state()?.error, running: engine.vendor.running,
                    })).toEqual([expect.stringContaining(first)]);
                }, waiting);
                if (options?.sharedEditor) await vi.waitFor(() => {
                    expect(bridge.get(runId)).toMatchObject({
                        permissionMode: options.permissionMode,
                        launch: { workPermissionAuthority: { admittedPermissionCeiling: 'read-only' } },
                    });
                }, waiting);
                await run(conversation);
            } finally {
                unsubscribe();
                await bridge.stop(runId);
            }
        },
    });
}

async function startClaudeBackgroundTask(vendor: SimulatedVendor) {
    const { frames } = claudeBackground.steps[0]!;
    await vendor.replay!(frames.filter(frame =>
        (frame.type === 'system' && frame.subtype === 'task_started')
        || (frame.type === 'assistant' && frame.message.content.some(block => block.type === 'tool_use'))
        || (frame.type === 'user' && frame.message.content.some(block => block.type === 'tool_result'))));
}

async function startReport(conversation: ReportConversation, vendor: SimulatedVendor, agent: string, withText = true) {
    await prompts(vendor, first);
    await vi.waitFor(() => expect(conversation.readWorking()).toBe(true), waiting, { timeout: 15_000 });
    if (agent === 'Claude') await startClaudeBackgroundTask(vendor);
    await finishAnswer(vendor, conversation, 'The work is running in the background.');
    const finish = await beginReport(vendor, agent, withText);
    await vi.waitFor(() => expect(conversation.readWorking()).toBe(true), waiting, { timeout: 15_000 });
    return finish;
}

describe.each(surfaces)('%s', surface => {
    const reportEngines = engines.filter(([agent]) => agent === 'Codex' || (agent === 'Claude' && surface !== 'Run in a Session'));
    describe.each(reportEngines)('%s', (agent, withEngine) => {
        if (agent === 'Claude') {
            it.each([
                ['report first', 0], ['report first', 400], ['reply first', 0],
            ] as const)(
                'keeps one Claude report and reply (%s, acknowledgment delay %i ms)',
                { timeout: 60_000 },
                async (order, delay) => {
                    // Claude's command_lifecycle frame decides when the vendor takes the person's message.
                    claudeSdk.acknowledgePrompts = false;
                    try {
                        await withClaudeEngine(async engine => {
                            const { vendor } = engine;
                            const reaches = () => vendor.replay!(claudeBackground.steps[0]!.frames.filter(
                                frame => frame.type === 'command_lifecycle' && frame.state === 'started'));
                            const firstReceived = Promise.withResolvers<void>();
                            const opening = withConversation(surface, engine, async conversation => {
                                await firstReceived.promise;
                                await startClaudeBackgroundTask(vendor);
                                await finishAnswer(vendor, conversation, 'The work is running in the background.');
                                const reportFrames = claudeBackground.steps[1]!.frames;
                                const notify = () => vendor.replay!(reportFrames.filter(
                                    frame => frame.type === 'system' && frame.subtype === 'task_notification'));
                                const finishReport = async () => {
                                    await vendor.say(report);
                                    await vendor.replay!(reportFrames.filter(frame => frame.type === 'result'));
                                };
                                if (order === 'report first') await notify();
                                const send = conversation.send(second);
                                void send.catch(() => undefined);
                                await prompts(vendor, first, second);
                                if (order === 'report first') await finishReport();
                                if (delay) await new Promise(resolve => setTimeout(resolve, delay));
                                await reaches();
                                await send;
                                await finishAnswer(vendor, conversation, 'Answer to the overlapping message.');
                                if (order === 'reply first') {
                                    await notify();
                                    await finishReport();
                                }
                                const readReportTexts = conversation.readReportTexts ?? conversation.readTexts!;
                                await vi.waitFor(() => expect(readReportTexts().filter(text => text.includes(report))).toEqual([report]), waiting, { timeout: 15_000 });
                                const nextSend = conversation.send(third);
                                void nextSend.catch(() => undefined);
                                await prompts(vendor, first, second, third);
                                await reaches();
                                await nextSend;
                                await finishAnswer(vendor, conversation, 'Answer to the next message.');
                            });
                            void opening.catch(() => undefined);
                            try {
                                await prompts(vendor, first);
                                await reaches();
                            } catch (error) {
                                firstReceived.reject(error);
                            } finally {
                                firstReceived.resolve();
                                await opening;
                            }
                        });
                    } finally {
                        claudeSdk.acknowledgePrompts = true;
                    }
                },
            );
        }
        for (const choice of choices) {
            it(`autonomous report, then ${choice}`, { timeout: 60_000 }, () => withEngine(engine => {
                const exercise = async (conversation: ReportConversation) => {
                    const { vendor } = engine;
                    const finish = await startReport(conversation, vendor, agent);
                    if (choice === 'Stop') {
                        await conversation.stop();
                        await vi.waitFor(() => expect(conversation.readWorking()).toBe(false), waiting, { timeout: 15_000 });
                        await prompts(vendor, first);
                    } else if (choice === 'add to turn' && surface === 'Session' && agent === 'Codex') {
                        // Codex owns this turn, so Home keeps the message queued until it can send it normally.
                        await conversation.send(second, choice);
                        await vi.waitFor(() => expect(conversation.readRefusals!()).toEqual(['conditional_steer_unavailable']), waiting, { timeout: 15_000 });
                        expect(vendor.steers).toEqual([]);
                        await finish();
                        await vi.waitFor(() => expect(conversation.readWorking()).toBe(false), waiting, { timeout: 15_000 });
                        await prompts(vendor, first);
                    } else {
                        const send = conversation.send(second, choice);
                        void send.catch(() => undefined);
                        if (surface === 'Run in a Session') await send;
                        if (choice === 'add to turn' && surface === 'Session') {
                            // Claude takes a new prompt while its background report is still open.
                            await send;
                            await prompts(vendor, first, second);
                            expect(vendor.steers).toEqual([]);
                        }
                        if (choice !== 'stop and send') await finish();
                        await send;
                        await prompts(vendor, first, second);
                        await finishAnswer(vendor, conversation, 'Answer after the background report.');
                        await prompts(vendor, first, second);
                    }
                    expect(vendor.stops).toBe(choice === 'Stop' || choice === 'stop and send' ? 1 : 0);
                    if (surface === 'Session') {
                        await vi.waitFor(() => expect(conversation.readTexts!().filter(text => text.includes(report))).toEqual([report]), waiting, { timeout: 15_000 });
                    }
                };
                return surface === 'Run in a Session' ? withQueuedSessionRun(engine, exercise) : withConversation(surface, engine, exercise);
            }));
        }
    });
});

describe('Codex reports from a Run in a Session', () => {
    it('reuses the person’s file grant during an answer and its own turn in Default', { timeout: 60_000 }, () =>
        withCodexEngine(engine => withQueuedSessionRun(engine, async conversation => {
            const { vendor, grantableTool } = engine;
            const patch = grantableTool!;
            await expect(Promise.all([vendor.askForTool(patch), conversation.answer('approved_for_session')]))
                .resolves.toEqual(['allowed', undefined]);
            expect(await vendor.askForTool(patch)).toBe('allowed');

            const finish = await startReport(conversation, vendor, 'Codex');
            expect(await vendor.askForTool({ ...patch, turnId: codexReportTurnId })).toBe('allowed');
            expect(conversation.readOpenAsks()).toBe(0);
            await finish();
        }, { permissionMode: 'default' })),
    );

    it.each(['wait for turn', 'add to turn', 'stop and send'] as const)(
        'keeps the report in the transcript after %s',
        { timeout: 60_000 },
        choice => withCodexEngine(engine => withQueuedSessionRun(engine, async conversation => {
            const { vendor } = engine;
            const finish = await startReport(conversation, vendor, 'Codex');
            await conversation.send(second, choice);
            if (choice !== 'stop and send') await finish();
            await prompts(vendor, first, second);
            await finishAnswer(vendor, conversation, 'Answer after the background report.');
            await vi.waitFor(() => {
                expect(conversation.readTexts!().filter(text => text.includes(report))).toEqual([report]);
            }, waiting);
            await prompts(vendor, first, second);
        })),
    );
});

const ownTurnModes = [
    ['workspace_write', true],
    ['yolo', true],
    ['read_only', false],
    ['default', false],
] as const;

describe.each(['Workflow Run without an approval target', 'Run in a Session'] as const)('%s permission modes', surface => {
    const command = 'touch sample';

    async function exercise(
        engine: SimulatedEngine,
        agent: string,
        mode: RunPermissionMode,
        allowed: boolean,
        requestReportCommand: () => Promise<boolean>,
        sharedEditor?: true,
    ) {
        // A Workflow supplies no approval target here. The Session has a person who can answer.
        const asks = surface === 'Run in a Session' && mode === 'default';
        const run = async (conversation: ReportConversation & { readOpenAsks(): number; answer?: QueuedSessionRunConversation['answer'] }) => {
            const { vendor } = engine;
            await prompts(vendor, first);
            if (mode !== 'default' && !sharedEditor) {
                expect(await vendor.askForTool({ name: 'Bash', input: { command } })).toBe(allowed ? 'allowed' : 'refused');
            }
            const codexWithNoAnswer = agent === 'Codex' && mode === 'default' && !asks;
            const finish = await startReport(conversation, vendor, agent, !codexWithNoAnswer);
            const requested = requestReportCommand();
            if (asks) {
                await vi.waitFor(() => expect(conversation.readOpenAsks()).toBe(1), waiting);
                await conversation.answer!('approved');
            }
            expect(await requested).toBe(allowed || asks);
            expect(conversation.readOpenAsks()).toBe(0);
            await finish();
            if (codexWithNoAnswer) await vi.waitFor(() => {
                expect(conversation.readTurn()?.error).toMatchObject({
                    refusedTool: { reasonCode: 'execution_run_interaction_unavailable' },
                });
            }, waiting);
        };
        return surface === 'Run in a Session'
            ? withQueuedSessionRun(engine, run, { permissionMode: mode, sharedEditor })
            : withConversation('background Run', engine, run, false, mode, 'autonomous-report-workflow');
    }

    it.each(ownTurnModes)('Claude uses %s for the Agent’s own command', { timeout: 60_000 }, (mode, allowed) =>
        withClaudeEngine(engine => exercise(engine, 'Claude', mode, allowed, async () => {
            const answer = await engine.vendor.readToolApproval('Bash', { command });
            if (mode === 'default' && surface !== 'Run in a Session') {
                expect(answer).toMatchObject({
                    behavior: 'deny', message: describeToolPermissionRefusalV1('execution_run_interaction_unavailable'),
                });
            }
            return answer.behavior === 'allow';
        })),
    );

    if (surface === 'Run in a Session') {
        it('asks for Claude’s own command under a shared editor’s read-only ceiling', { timeout: 60_000 }, () =>
            withClaudeEngine(engine => exercise(engine, 'Claude', 'workspace_write', false, async () =>
                (await engine.vendor.readToolApproval('Bash', { command })).behavior === 'allow', true)));
    }

    function codex(mode: RunPermissionMode, allowed: boolean, sharedEditor?: true) {
        return withCodexEngine(engine => exercise(engine, 'Codex', mode, allowed, async () =>
            await engine.vendor.requestCommandApproval({
                threadId: '$conversation', turnId: 'background-report', itemId: 'report-command',
                command, cwd: '$workspace', availableDecisions: ['accept', 'cancel'],
            }) === 'accept',
        sharedEditor));
    }

    it.each(ownTurnModes)('Codex uses %s for the Agent’s own command', { timeout: 60_000 },
        (mode, allowed) => codex(mode, allowed));

    if (surface === 'Run in a Session') {
        it('keeps a shared editor’s read-only ceiling for the Agent’s own command', { timeout: 60_000 },
            () => codex('workspace_write', false, true));
    }
});
