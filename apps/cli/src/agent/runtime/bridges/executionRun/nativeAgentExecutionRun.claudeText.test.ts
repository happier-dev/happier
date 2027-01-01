import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isRecord } from '@happier-dev/plugin-sdk';
import { readCapturedField } from '@/testkit/http/capturedRequest';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type { AgentConversationOpener, AgentExecutionRunRuntimeContextV1, AgentRuntime, AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { createClaudeNativeRuntime } from '../../../../../../../packages/plugins/claude/src/agent/runtime/nativeRuntime';
import { createEventsFixture, createPluginContextFixture, createSdkExecFixture, createSessionHooksFixture, createTerminalHostFixture } from '../../../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import { createClaudeUnifiedTerminalTurnOperations } from '../../../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/turnOperations';
import { createClaudeAgentSdkTurnOperations } from '../../../../../../../packages/plugins/claude/src/agent/runtime/remote/sdk/session';
import { VoiceAgentManager } from '@/agent/voice/agent/VoiceAgentManager';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry } from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { ConnectedServiceTemporaryThrottleRetryScheduler } from '@/daemon/connectedServices/runtimeAuth/temporaryThrottleRetryScheduler';
import { applyConnectedServiceRuntimeAuthFailureSourceBinding, recoverConnectedServiceRuntimeFailure } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import { sanitizeConnectedServiceRuntimeFailureClassification } from '@/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';
import { resolveContinuationResumePromptMode } from '@/daemon/connectedServices/continuation/switchRecovery';
import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import { reloadConfiguration } from '@/configuration';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createNativeAgentExecutionRunHostRuntime, createNativeAgentSessionInteractionHostRuntime } from './nativeAgentExecutionRun';
import { createVoiceSessionContextLease } from './testkit/nativeSessionContext';
import { createLazyExecutionRunHostRuntime } from './hostRuntime/lazy';
import { withExecutionRunHostRuntimeCleanup } from './hostRuntime/cleanup';
import { createExecutionRunControllerMessageHandler } from './messages/sessionStateEmission';
import { stopExecutionRun } from './executionRunStop';
import { createClaudeModelPoolRecoveryFixture, emitRecordedClaudeSessionLimit } from './testkit/claudeQuotaPool.testkit';
import type { FinishExecutionRun } from './executionRunFinishRun';
import { sendBackendLongLivedRun } from './send/backendLongLivedPrompt';
import { executeBoundedBackendRun } from './bounded/loop';
import type { ExecutionRunState } from './executionRunTypes';
import { registerTranscriptSecret, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';

afterEach(() => { vi.unstubAllEnvs(); reloadConfiguration(); });

async function emitClaudeSessionStart(
    context: ReturnType<typeof createPluginContextFixture>,
    providerSessionId: string,
    source: 'startup' | 'resume',
    transcriptPath: string,
) {
    // Claude invokes SessionStart through the hook plugin before SDK initialization.
    const hook = vi.mocked(context.agentRuntime.sessionHooks.startServer).mock.lastCall?.[0].onSessionHook;
    if (!hook) throw new Error('Claude did not open its SessionStart hook');
    await hook(providerSessionId, { hook_event_name: 'SessionStart', session_id: providerSessionId,
        source, transcript_path: transcriptPath });
}

function createClaudeRunFixtureServices() {
    const services = createUnavailablePluginServices();
    // Only the launch environment is needed by these simulated vendor sessions.
    return Promise.resolve({ ...services, exec: { ...services.exec, readEnvironment: () => ({}) } });
}

it.each(['finish', 'stop'] as const)('rotates a Claude Run, steers its one continuation, and can %s in the original Run', async terminal => {
    const cwd = await mkdtemp(join(tmpdir(), 'happier-claude-run-quota-'));
    vi.stubEnv('HAPPIER_HOME_DIR', cwd);
    reloadConfiguration();
    const runId = 'claude-quota-run';
    const providerSessionId = 'claude-native-conversation';
    const sdk = createSdkExecFixture();
    const boundary = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: sdk.service });
    const promptRows = (process: (typeof sdk.processes)[number]) => process.written.flatMap(record =>
        isRecord(record) && record.type === 'user' && isRecord(record.message) && typeof record.message.content === 'string'
            ? [record.message.content] : []);
    // The vendor file follow can lag its stdout. Publish its accepted prompt on drain.
    vi.mocked(boundary.agentRuntime.transcripts.fileFollow.follow).mockImplementation(async input => ({
        id: 'claude-run-quota-source', close: async () => {},
        async drainNow() {
            const process = sdk.processes.at(-1);
            if (!process) return;
            const [prompt] = promptRows(process);
            if (prompt === undefined) return;
            await input.onLine({ sourcePath: input.path, sequence: 1, line: JSON.stringify({
                type: 'user', uuid: 'first-native-input', sessionId: providerSessionId, message: { role: 'user', content: prompt },
            }) });
        },
    }));
    const recovery = createClaudeModelPoolRecoveryFixture({ runId, cwd });
    const { nowMs } = recovery;
    const runtime = createClaudeNativeRuntime({
        resolveSupportsEffort: async () => false, resolveSupportsSystemPromptSnapshotOff: async () => false,
        openSession: async ({ request }) => createClaudeAgentSdkTurnOperations({
            ctx: boundary, directory: request.cwd, happierSessionId: request.sessionId,
            launchEnv: request.launchEnvironment?.values ?? {}, permissionMode: 'default',
            enableSessionResumability: true, publishTranscriptMessages: true,
            ...(request.kind === 'resume' ? { initialProviderSessionId: request.providerSessionId } : {}),
        }),
    });
    const host = createNativeAgentSessionInteractionHostRuntime({
        runtime,
        services: createClaudeRunFixtureServices(),
        lease: { pluginId: 'happier.agent.claude', pluginVersion: '1.0.0', agentId: 'claude', localAgentId: 'claude',
            occurrenceId: 'claude-quota-runtime', isCurrent: () => true },
        options: {
            cwd, runId, scope: 'session_owned', backendId: 'claude', permissionMode: 'read_only',
            isolation: { env: recovery.primaryEnvironment },
            start: { intent: 'agent', runClass: 'long_lived', retentionPolicy: 'resumable' },
            prepareRuntimeFailureRecovery: recovery.prepareRuntimeFailureRecovery,
        },
        sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn', 'steer'], cancel: true },
        createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
    });
    const run: ExecutionRunState = { runId, callId: 'quota-call', sidechainId: 'quota-sidechain',
        sessionId: 'parent-session', depth: 1, intent: 'agent', backendId: 'claude',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: '', permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: nowMs() };
    const runs = new Map([[runId, run]]);
    const finishRun = vi.fn<FinishExecutionRun>(async (id, next) => {
        runs.set(id, { ...runs.get(id)!, ...next });
    });
    const terminalEvents: Array<{ kind: string; turnId: string }> = [];
    let originalTurnId: string | undefined;
    const unwatch = host.subscribeRuntimeEvents?.(event => {
        if (event.kind === 'turn-start') originalTurnId ??= event.turnId;
        if (event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled') {
            terminalEvents.push({ kind: event.kind, turnId: event.turnId });
        }
    });
    let unsubscribe: (() => void) | undefined;
    try {
        const { runtimeId } = await host.provisionRuntime();
        const ctrl: ExecutionRunBackendController = {
            kind: 'backend', controllerOccurrenceId: 'quota-controller', backend: host, backendSupportsResume: true, runtimeId,
            buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null, cancelled: false,
            turnCount: 0, turnEpoch: 0, turnInFlight: false, turnCancelReason: null, turnCancelEpoch: null,
            admittedLiveInterventions: [], admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
            terminalPromise: Promise.resolve(), resolveTerminal() {},
        };
        const controllers = new Map([[runId, ctrl]]);
        const sendAcp = async () => {};
        const writeActivityMarker = async () => {};
        unsubscribe = host.subscribeMessages(createExecutionRunControllerMessageHandler({ ctrl, runId, sidechainId: run.sidechainId,
            computeSidechainStreamText: text => text, sendAcp, parentProvider: 'claude', runs,
            backendSupportsResume: true, writeActivityMarker, getNowMs: nowMs }));
        const send = (params: Parameters<typeof sendBackendLongLivedRun>[0]['params']) => sendBackendLongLivedRun({
            runId, params, runs, controllers, maxTurns: null,
            getNowMs: nowMs, finishRun, sendAcp, parentProvider: 'claude', writeActivityMarker,
        });
        await expect(send({ message: 'Keep working once', localInputId: 'original-input' })).resolves.toEqual({ ok: true });
        const [first] = sdk.processes;
        if (!first) throw new Error('Claude did not open the primary account process');
        await emitClaudeSessionStart(boundary, providerSessionId, 'startup', join(cwd, 'native.jsonl'));
        await sdk.emitSessionHook(providerSessionId, { hook_event_name: 'UserPromptSubmit', prompt: promptRows(first)[0] });
        await emitRecordedClaudeSessionLimit(first, providerSessionId);
        await vi.waitFor(() => expect(sdk.processes).toHaveLength(2));
        const continued = sdk.processes[1]!;
        await vi.waitFor(() => expect(promptRows(continued)).toHaveLength(1));
        await emitClaudeSessionStart(boundary, providerSessionId, 'resume', join(cwd, 'native.jsonl'));
        await sdk.emitSessionHook(providerSessionId, { hook_event_name: 'UserPromptSubmit', prompt: promptRows(continued)[0] });
        await expect(send({ message: 'Include the check', delivery: 'steer' })).resolves.toEqual({ ok: true });
        expect(promptRows(first)).toEqual(['Keep working once']);
        expect(promptRows(continued)).toEqual(['Continue where you left off', 'Include the check']);
        expect(recovery.commits).toEqual([recovery.backup]);
        const launches = sdk.spawnClient.mock.calls.map(([request]) => request.launch);
        expect(launches).toHaveLength(2);
        expect(launches[0].env?.CLAUDE_CONFIG_DIR).toBe(recovery.primaryEnvironment.CLAUDE_CONFIG_DIR);
        expect(launches[0].args).not.toContain('--resume');
        expect(launches[1].env?.CLAUDE_CONFIG_DIR).toBe(recovery.backupEnvironment.CLAUDE_CONFIG_DIR);
        expect(launches[1].args).toEqual(expect.arrayContaining(['--resume', providerSessionId]));
        expect(originalTurnId).toBeTruthy();
        expect(terminalEvents).toEqual([]);
        expect(runs.get(runId)?.inputTurns?.current).toMatchObject({ inputIds: ['original-input'], state: 'active' });

        if (terminal === 'finish') {
            const answer = 'Finished with the added check.';
            await continued.emit({ type: 'stream_event', uuid: 'continued-delta', session_id: providerSessionId, parent_tool_use_id: null,
                event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } } });
            await vi.waitFor(() => expect(ctrl.buffer).toBe(answer));
            await continued.emit({ type: 'assistant', uuid: 'continued-answer', session_id: providerSessionId,
                message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: answer }] } });
            await continued.emit({ type: 'result', uuid: 'continued-result', subtype: 'success', is_error: false,
                session_id: providerSessionId, result: answer, num_turns: 1, total_cost_usd: 0, duration_ms: 10, duration_api_ms: 8 });
            await vi.waitFor(() => expect(runs.get(runId)?.inputTurns?.last).toMatchObject({
                inputIds: ['original-input'], state: 'completed', result: { kind: 'text', value: answer },
            }));
            expect(terminalEvents).toEqual([{ kind: 'turn-complete', turnId: originalTurnId }]);
            expect(finishRun).not.toHaveBeenCalled();
        } else {
            const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => host });
            await expect(stopExecutionRun({ runId, runs, controllers, voiceAgentManager, getNowMs: nowMs, finishRun }))
                .resolves.toMatchObject({ ok: true, status: 'cancelled' });
            expect(finishRun).toHaveBeenCalledExactlyOnceWith(runId, expect.objectContaining({ status: 'cancelled' }),
                expect.objectContaining({ output: expect.objectContaining({ runId, status: 'cancelled' }) }));
            expect(runs.get(runId)?.inputTurns?.last).toMatchObject({ inputIds: ['original-input'], state: 'cancelled' });
            expect(terminalEvents.filter(event => event.kind !== 'turn-cancelled')).toEqual([]);
        }
        expect([...runs.keys()]).toEqual([runId]);
        expect(sdk.processes).toHaveLength(2);
    } finally {
        unsubscribe?.();
        unwatch?.();
        recovery.dispose();
        await host.dispose();
        await rm(cwd, { recursive: true, force: true });
    }
});

it('answers a bounded Claude Review once when quota clears three seconds late', async () => {
    const runId = 'claude-delayed-review';
    const providerSessionId = 'claude-native-review';
    const sdk = createSdkExecFixture();
    const boundary = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service,
        { exec: sdk.service });
    const readPrompts = (process: (typeof sdk.processes)[number]) =>
        process.written.flatMap(row => isRecord(row) && row.type === 'user' && isRecord(row.message)
            && typeof row.message.content === 'string' ? [row.message.content] : []);
    vi.mocked(boundary.agentRuntime.transcripts.fileFollow.follow).mockImplementation(async input => ({
        id: 'native-review-source', close: async () => {},
        async drainNow() {
            const process = sdk.processes.at(-1);
            const prompt = process && readPrompts(process)[0];
            if (prompt === undefined) return;
            await input.onLine({ sourcePath: input.path, sequence: 1, line: JSON.stringify({
                type: 'user', uuid: 'first-review-input', sessionId: providerSessionId, message: { role: 'user', content: prompt },
            }) });
        },
    }));
    const resetAtMs = Date.UTC(2026, 11, 29, 8, 13);
    let nowMs = resetAtMs - 2_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(nowMs);
    const getNowMs = () => nowMs;
    const rows = new Map<string, unknown>();
    const nextChecks: number[] = [];
    const quotaChecks: number[] = [];
    const temporaryThrottleScheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
        nowMs: getNowMs,
        store: { read: key => rows.get(key) ?? null, write: (key, value) => { rows.set(key, value); } },
        resume: async () => ({ status: 'continued' }),
    });
    const runtime = createClaudeNativeRuntime({
        resolveSupportsEffort: async () => false, resolveSupportsSystemPromptSnapshotOff: async () => false,
        openSession: async ({ request }) => createClaudeAgentSdkTurnOperations({
            ctx: boundary, directory: request.cwd, happierSessionId: request.sessionId,
            launchEnv: {}, permissionMode: 'default', enableSessionResumability: true, publishTranscriptMessages: true,
            ...(request.kind === 'resume' ? { initialProviderSessionId: request.providerSessionId } : {}),
        }),
    });
    const host = createNativeAgentSessionInteractionHostRuntime({ runtime, services: createClaudeRunFixtureServices(),
        lease: { pluginId: 'happier.agent.claude', pluginVersion: '1.0.0', agentId: 'claude', localAgentId: 'claude',
            occurrenceId: runId, isCurrent: () => true },
        options: { cwd: '/tmp/claude-delayed-review', runId, scope: 'session_owned', backendId: 'claude',
            permissionMode: 'read_only', start: { intent: 'review', runClass: 'bounded', retentionPolicy: 'ephemeral' },
            async prepareRuntimeFailureRecovery({ diagnostic, interruptedOriginId, signal, onRecoveryWaiting }) {
                const failure = sanitizeConnectedServiceRuntimeFailureClassification(
                    readCapturedField(diagnostic.details, 'runtimeAuthClassification'));
                if (!failure) throw new Error('Review must retain its Claude quota classification');
                const serviceId = 'happier.agent.claude/claude-subscription';
                const profileId = 'review-profile';
                const result = await recoverConnectedServiceRuntimeFailure({
                    scope: { kind: 'run', runId }, selection: { kind: 'profile', serviceId, profileId },
                    classification: applyConnectedServiceRuntimeAuthFailureSourceBinding(failure,
                        { serviceId, profileId, groupId: null, generation: null, credentialRevision: 'csr_abcdefghijklmnopqrstuv' }),
                    switchCoordinator: null, temporaryThrottleScheduler, signal, isCurrent: () => !signal.aborted,
                    nowMs: getNowMs,
                    continuation: { interruptedOriginId, resumePromptMode: 'standard', recoveryKind: failure.kind, customResumePrompt: null },
                    checkAccountLimit: async () => {
                        quotaChecks.push(nowMs - resetAtMs);
                        return nowMs < resetAtMs + 3_000 ? 'waiting' : 'ready';
                    },
                    onRecoveryWaiting: recovery => {
                        if (recovery.nextCheckAtMs !== null) nextChecks.push(recovery.nextCheckAtMs - resetAtMs);
                        onRecoveryWaiting?.(recovery);
                    },
                });
                return result.status === 'continue' ? { ...result, prepareResume: async () => undefined } : result;
            },
        },
        sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
        createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
    });
    const terminalEvents: string[] = [];
    const stopObserving = host.subscribeRuntimeEvents?.(event => {
        if (event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled') {
            terminalEvents.push(event.kind);
        }
    });
    let unsubscribe: (() => void) | undefined;
    try {
        const { runtimeId } = await host.provisionRuntime();
        const ctrl: ExecutionRunBackendController = {
            kind: 'backend', controllerOccurrenceId: runId, backend: host, backendSupportsResume: true, runtimeId,
            buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null, cancelled: false,
            turnCount: 0, turnEpoch: 0, turnInFlight: false, turnCancelReason: null, turnCancelEpoch: null,
            admittedLiveInterventions: [], admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
            terminalPromise: Promise.resolve(), resolveTerminal() {},
        };
        const run: ExecutionRunState = { runId, callId: 'review-call', sidechainId: 'review-sidechain',
            sessionId: 'review-parent', depth: 1, intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            backendId: 'claude', instructions: 'Review the change', permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: nowMs };
        const runs = new Map([[runId, run]]);
        const finishRun = vi.fn<FinishExecutionRun>(async (id, result) => { runs.set(id, { ...runs.get(id)!, ...result }); });
        unsubscribe = host.subscribeMessages(createExecutionRunControllerMessageHandler({
            ctrl, runId, sidechainId: run.sidechainId, computeSidechainStreamText: value => value,
            sendAcp: async () => {}, parentProvider: 'claude', runs, backendSupportsResume: true,
            writeActivityMarker: async () => {}, getNowMs,
        }));
        const execution = executeBoundedBackendRun({ runId, callId: run.callId, sidechainId: run.sidechainId,
            startedAtMs: nowMs, params: { ...run, localInputId: 'review-input' }, controllers: new Map([[runId, ctrl]]),
            runs, sendAcp: async () => {}, parentProvider: 'claude', getNowMs, boundedTimeoutMs: null, finishRun,
        });
        void execution.catch(() => undefined);
        await vi.waitFor(() => expect(sdk.processes).toHaveLength(1));
        const first = sdk.processes[0]!;
        await vi.waitFor(() => expect(readPrompts(first)).toHaveLength(1));
        await emitClaudeSessionStart(boundary, providerSessionId, 'startup', '/tmp/claude-delayed-review/review.jsonl');
        await sdk.emitSessionHook(providerSessionId, { hook_event_name: 'UserPromptSubmit', prompt: readPrompts(first)[0] });
        await first.emit({ type: 'assistant', uuid: 'review-quota', session_id: providerSessionId, isApiErrorMessage: true,
            error: 'rate_limit', resetsAtMs: resetAtMs,
            message: { role: 'assistant', content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 9:13am (Europe/Amsterdam)" }] },
        });
        await vi.waitFor(() => expect(nextChecks).toEqual([0]));
        for (const offset of [0, 1_000, 2_000, 4_000]) {
            expect(temporaryThrottleScheduler.read('run:' + runId)?.nextRetryAtMs).toBe(resetAtMs + offset);
            expect(sdk.processes).toHaveLength(1);
            nowMs = resetAtMs + offset;
            vi.setSystemTime(nowMs);
            await temporaryThrottleScheduler.wake({ sessionId: 'run:' + runId, reason: 'timer' });
        }
        expect(quotaChecks).toEqual([0, 1_000, 2_000, 4_000]);
        expect(nextChecks).toEqual(quotaChecks);
        await vi.waitFor(() => expect(sdk.processes).toHaveLength(2));
        const resumed = sdk.processes[1]!;
        await vi.waitFor(() => expect(readPrompts(resumed)).toHaveLength(1));
        await emitClaudeSessionStart(boundary, providerSessionId, 'resume', '/tmp/claude-delayed-review/review.jsonl');
        await sdk.emitSessionHook(providerSessionId, { hook_event_name: 'UserPromptSubmit', prompt: readPrompts(resumed)[0] });
        vi.useRealTimers();
        const answer = JSON.stringify({ reviewOutcome: 'complete', summary: 'Review completed once',
            overviewMarkdown: 'The change has no actionable defects.', findings: [], questions: [], assumptions: [] });
        await resumed.emit({ type: 'stream_event', uuid: 'review-answer-delta', session_id: providerSessionId, parent_tool_use_id: null,
            event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } } });
        await vi.waitFor(() => expect(ctrl.buffer).toBe(answer));
        await resumed.emit({ type: 'assistant', uuid: 'review-answer', session_id: providerSessionId,
            message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: answer }] } });
        await resumed.emit({ type: 'result', uuid: 'review-result', subtype: 'success', is_error: false,
            session_id: providerSessionId, result: answer, num_turns: 1, total_cost_usd: 0, duration_ms: 10, duration_api_ms: 8 });
        await vi.waitFor(() => expect(terminalEvents).toEqual(['turn-complete']));
        await vi.waitFor(() => {
            expect(sdk.processes.flatMap(readPrompts)).toHaveLength(2);
            expect(finishRun).toHaveBeenCalledTimes(1);
        });
        await execution;
        expect(runs.get(runId)).toMatchObject({ status: 'succeeded',
            inputTurns: { last: { inputIds: ['review-input'], state: 'completed' } } });
        expect(sdk.processes.map(readPrompts)).toEqual([[expect.stringContaining('Review the change')], ['Continue where you left off']]);
    } finally { vi.useRealTimers(); stopObserving?.(); unsubscribe?.(); temporaryThrottleScheduler.dispose(); await host.dispose(); }
});

it.each(['off', 'standard'] as const)('settles consecutive Claude SDK quota failures through real recovery with continuation %s', async resumeMode => {
    const sdk = createSdkExecFixture();
    const readNativePromptCount = () => sdk.written.filter(record => record !== null && typeof record === 'object'
        && 'type' in record && record.type === 'user').length;
    const boundary = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service,
        { exec: sdk.service });
    let persistedPrompt = '';
    // Native JSONL persistence is an OS boundary. The accepted prompt is already
    // on disk when quota fails, but its file notification has not arrived yet.
    vi.mocked(boundary.agentRuntime.transcripts.fileFollow.follow).mockImplementation(async input => ({
        id: 'quota-native-proof', close: async () => {}, drainNow: async () => {
            await input.onLine({ line: JSON.stringify({ type: 'user', uuid: 'quota-user-row',
                sessionId: 'native-consecutive-quota', message: { role: 'user', content: persistedPrompt } }),
                sourcePath: input.path, sequence: 1 });
        },
    }));
    const runtime = createClaudeNativeRuntime({
        resolveSupportsEffort: async () => false, resolveSupportsSystemPromptSnapshotOff: async () => false,
        openSession: async ({ request }) => createClaudeAgentSdkTurnOperations({
            ctx: boundary, directory: request.cwd, happierSessionId: request.sessionId,
            launchEnv: {}, permissionMode: 'default',
            enableSessionResumability: true,
            ...(request.kind === 'resume' ? { initialProviderSessionId: request.providerSessionId } : {}),
        }),
    });
    const rows = new Map<string, unknown>();
    const recoveryDecisions: Array<Readonly<{ turnId: string; status: string; reason?: string }>> = [];
    let nowMs = Date.UTC(2026, 10, 13, 12);
    const switchCoordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
        leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: Date.now,
        // Group persistence and native generation application are external
        // boundaries. A selected single profile must never touch them.
        loadState: async () => { throw new Error('No group state exists for this profile'); },
        commitSwitch: async () => { throw new Error('A profile cannot commit a group switch'); },
        applyGeneration: async () => { throw new Error('A profile cannot apply a group generation'); },
    });
    const temporaryThrottleScheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
        nowMs: () => nowMs,
        store: { read: key => rows.get(key) ?? null, write: (key, value) => { rows.set(key, value); } },
        resume: async () => ({ status: 'continued' }),
    });
    const host = createNativeAgentSessionInteractionHostRuntime({ runtime,
        services: createClaudeRunFixtureServices(),
        lease: { pluginId: 'happier.agent.claude', pluginVersion: '1.0.0', agentId: 'claude', localAgentId: 'claude',
            occurrenceId: 'claude-consecutive-quota', isCurrent: () => true },
        options: { cwd: '/tmp/claude-consecutive-quota', runId: 'claude-consecutive-quota', scope: 'session_owned',
            backendId: 'claude', permissionMode: 'read_only',
            async prepareRuntimeFailureRecovery({ diagnostic, interruptedOriginId, signal, onRecoveryWaiting }) {
                const failure = sanitizeConnectedServiceRuntimeFailureClassification(
                    readCapturedField(diagnostic.details, 'runtimeAuthClassification'));
                if (!failure) throw new Error('The SDK quota failure must retain its recovery classification');
                const serviceId = 'happier.agent.claude/claude-subscription';
                const profileId = 'quota-profile';
                const resumePromptMode = await resolveContinuationResumePromptMode({ serviceId,
                    readAccountSettings: () => ({ usageLimitRecoverySettingsV1: { resumePromptMode: resumeMode } }),
                });
                const result = await recoverConnectedServiceRuntimeFailure({
                    scope: { kind: 'run', runId: 'claude-consecutive-quota' },
                    selection: { kind: 'profile', serviceId, profileId },
                    classification: applyConnectedServiceRuntimeAuthFailureSourceBinding(failure,
                        { serviceId, profileId, groupId: null, generation: null, credentialRevision: 'csr_abcdefghijklmnopqrstuv' }),
                    switchCoordinator, temporaryThrottleScheduler, onRecoveryWaiting,
                    continuation: { interruptedOriginId, resumePromptMode, recoveryKind: failure.kind,
                        customResumePrompt: null }, signal, isCurrent: () => !signal.aborted, nowMs: Date.now,
                });
                recoveryDecisions.push({ turnId: interruptedOriginId, status: result.status,
                    ...(result.status === 'failed' ? { reason: result.reason } : {}) });
                return result.status === 'continue' ? { ...result, prepareResume: async () => undefined } : result;
            },
        },
        sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
        createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
    });
    const manager = new VoiceAgentManager({ createRuntime: () => withExecutionRunHostRuntimeCleanup(
        createLazyExecutionRunHostRuntime({ resolveRuntime: async () => host }), async () => {},
    ) });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(nowMs);
    try {
        const { voiceAgentId } = await manager.start({ backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            chatModelId: 'chat-model', commitModelId: 'chat-model', permissionIntent: 'default',
            idleTtlSeconds: 60, initialContext: '' });
        let expectedProcesses = 0;
        for (const attempt of [1, 2]) {
            const promptsBeforeTurn = readNativePromptCount();
            const { streamId } = await manager.startTurnStream({ voiceAgentId, userText: `Question ${attempt}` });
            // Successful recovery retains its SDK query for the next ordinary
            // turn; a terminal quota with continuation off closes that query.
            if (attempt === 1 || resumeMode === 'off') expectedProcesses += 1;
            await vi.waitFor(() => expect(sdk.processes).toHaveLength(expectedProcesses));
            await vi.waitFor(() => expect(readNativePromptCount()).toBe(promptsBeforeTurn + 1));
            const process = sdk.processes.at(-1)!;
            await vi.waitFor(() => expect(process.written).toContainEqual(expect.objectContaining({ type: 'user' })));
            // The process transport fixture carries unknown vendor JSON.
            const submitted = process.written.filter(record => record !== null && typeof record === 'object'
                && 'type' in record && record.type === 'user').at(-1) as { message: { content: string } };
            persistedPrompt = submitted.message.content;
            await emitClaudeSessionStart(boundary, 'native-consecutive-quota', attempt === 1 ? 'startup' : 'resume',
                '/tmp/claude-consecutive-quota/native.jsonl');
            await sdk.emitSessionHook('native-consecutive-quota', { hook_event_name: 'UserPromptSubmit', prompt: persistedPrompt });
            await process.emit({ type: 'assistant', uuid: `weekly-error-${attempt}`, session_id: 'native-consecutive-quota',
                isApiErrorMessage: true, isSidechain: false, error: 'rate_limit',
                message: { role: 'assistant', stop_reason: 'stop_sequence', content: [{ type: 'text',
                    // The second quota follows the first reset and continuation.
                    text: `You've hit your weekly limit · resets Nov ${attempt === 1 ? 14 : 21}, 4pm (Europe/Amsterdam)` }] } });
            let initialSettled: Awaited<ReturnType<typeof manager.readTurnStream>> | undefined;
            await vi.waitFor(async () => {
                const read = await manager.readTurnStream({ voiceAgentId, streamId, cursor: 0, waitForEvents: false });
                if (read.done) initialSettled = read;
                expect(read.done).toBe(true);
            });
            expect(initialSettled!.events).toContainEqual(expect.objectContaining({ t: 'error', errorCode: 'usage_limit' }));
            expect(initialSettled!.events.filter(event => event.t === 'error')).toHaveLength(1);
            expect(initialSettled!.events.some(event => event.t === 'done' || event.t === 'voice_output')).toBe(false);
            if (resumeMode === 'standard') {
                const waiting = temporaryThrottleScheduler.read('run:claude-consecutive-quota');
                expect(waiting).toMatchObject({ status: 'waiting', attemptCount: 0 });
                expect(initialSettled!.events).toContainEqual(expect.objectContaining({ t: 'error',
                    usageLimitRecovery: expect.objectContaining({ nextCheckAtMs: waiting!.nextRetryAtMs,
                        authSelectionKind: 'profile' }) }));
                expect(JSON.stringify(initialSettled!.events)).not.toContain('quota-profile');
                expect(manager.readCurrentRuntimeAuthority(voiceAgentId)?.runtimeState).toBe('active_turn');
                expect(recoveryDecisions).toHaveLength(attempt - 1);
                // A second spoken commit must consume the retained waiting fact,
                // without trying to admit another native turn or cancelling it.
                const nativePromptsBeforeRepeat = readNativePromptCount();
                const repeated = await manager.startTurnStream({ voiceAgentId, userText: 'Are you still waiting?' });
                let settled: Awaited<ReturnType<typeof manager.readTurnStream>> | undefined;
                await vi.waitFor(async () => {
                    const read = await manager.readTurnStream({ voiceAgentId, streamId: repeated.streamId,
                        cursor: 0, waitForEvents: false });
                    if (read.done) settled = read;
                    expect(read.done).toBe(true);
                });
                expect(settled!.events).toContainEqual(expect.objectContaining({ t: 'error', errorCode: 'usage_limit' }));
                expect(settled!.events.filter(event => event.t === 'error')).toHaveLength(1);
                expect(settled!.events).toContainEqual(expect.objectContaining({ t: 'error',
                    usageLimitRecovery: expect.objectContaining({ nextCheckAtMs: waiting!.nextRetryAtMs }) }));
                expect(settled!.events.some(event => event.t === 'done' || event.t === 'voice_output')).toBe(false);
                expect(sdk.processes).toHaveLength(expectedProcesses);
                expect(readNativePromptCount()).toBe(nativePromptsBeforeRepeat);
                expect(temporaryThrottleScheduler.read('run:claude-consecutive-quota')).toMatchObject({ status: 'waiting', attemptCount: 0 });
                expect(recoveryDecisions).toHaveLength(attempt - 1);
                // Advance the real scheduler's provider reset boundary. Voice did
                // not cancel or retry the native Run when its own stream settled.
                nowMs = waiting!.nextRetryAtMs!;
                vi.setSystemTime(nowMs);
                await temporaryThrottleScheduler.wake({ sessionId: waiting!.sessionId, reason: 'manual' });
                expectedProcesses += 1;
                await vi.waitFor(() => expect(sdk.processes).toHaveLength(expectedProcesses));
                // Once native continuation starts, the old waiting projection
                // must no longer disguise an ordinary active-turn refusal.
                const active = await manager.startTurnStream({ voiceAgentId, userText: 'Are you working now?' });
                let activeSettled: Awaited<ReturnType<typeof manager.readTurnStream>> | undefined;
                await vi.waitFor(async () => {
                    const read = await manager.readTurnStream({ voiceAgentId, streamId: active.streamId,
                        cursor: 0, waitForEvents: false });
                    if (read.done) activeSettled = read;
                    expect(read.done).toBe(true);
                });
                expect(activeSettled!.events).toContainEqual(expect.objectContaining({ t: 'error',
                    errorCode: 'agent_runtime_turn_already_active' }));
                await sdk.processes.at(-1)!.emit({ type: 'result', subtype: 'success', is_error: false,
                    session_id: 'native-consecutive-quota', result: 'Native recovery completed.' });
                await vi.waitFor(() => expect(manager.readCurrentRuntimeAuthority(voiceAgentId)?.runtimeState).toBe('idle'));
            } else {
                expect(manager.readCurrentRuntimeAuthority(voiceAgentId)?.runtimeState).toBe('idle');
                expect(initialSettled!.events).toContainEqual(expect.objectContaining({ t: 'error',
                    usageLimitResetAtMs: expect.any(Number) }));
            }
        }
        expect(recoveryDecisions).toEqual(resumeMode === 'off' ? [
            expect.objectContaining({ status: 'failed', reason: 'continuation_disabled' }),
            expect.objectContaining({ status: 'failed', reason: 'continuation_disabled' }),
        ] : [expect.objectContaining({ status: 'continue' }), expect.objectContaining({ status: 'continue' })]);
        expect(new Set(recoveryDecisions.map(result => result.turnId)).size).toBe(2);
        const promptsBeforeNextTurn = readNativePromptCount();
        const { streamId } = await manager.startTurnStream({ voiceAgentId, userText: 'Next question' });
        await vi.waitFor(() => expect(readNativePromptCount()).toBe(promptsBeforeNextTurn + 1));
        expect(sdk.processes).toHaveLength(expectedProcesses + (resumeMode === 'off' ? 1 : 0));
        await sdk.processes.at(-1)!.emit({ type: 'result', subtype: 'success', is_error: false,
            session_id: 'native-consecutive-quota', result: 'The next turn completed.' });
        await vi.waitFor(async () => expect(await manager.readTurnStream({ voiceAgentId, streamId,
            cursor: 0, waitForEvents: false })).toMatchObject({ done: true }));
    } finally { vi.useRealTimers(); temporaryThrottleScheduler.dispose(); await manager.dispose(); }
});

it.each([
    { hookFirst: false, apiError: false },
    { hookFirst: true, apiError: false },
    { hookFirst: false, apiError: true },
    { hookFirst: false, apiError: false, secret: 'synthetic-bounded-project-value' },
])('settles a Claude terminal child through the shared Session Run owner ($hookFirst, API error=$apiError)', async ({ hookFirst, apiError, secret }) => {
    const terminal = createTerminalHostFixture();
    const hooks = createSessionHooksFixture();
    const boundary = createPluginContextFixture(terminal.service, createEventsFixture().service, { sessionHooks: hooks.service });
    // The native JSONL file and hook transport are OS boundaries. Prime a real
    // primary row so the production publisher admits ordered source following.
    vi.mocked(boundary.agentRuntime.transcripts.fileFollow.follow).mockImplementation(async input => {
        await input.onLine({ line: JSON.stringify({ type: 'user', uuid: 'terminal-input', sessionId: 'claude-terminal-native',
            message: { role: 'user', content: 'Return the marker' } }), sourcePath: input.path, sequence: 1 });
        return { id: 'native-jsonl', drainNow: async () => {}, close: async () => {} };
    });
    let native: AgentSessionRuntime | undefined;
    const runtime = createClaudeNativeRuntime({
        resolveSupportsEffort: async () => false, resolveSupportsSystemPromptSnapshotOff: async () => false,
        openSession: async ({ request }) => createClaudeUnifiedTerminalTurnOperations({
            ctx: boundary, directory: request.cwd, happierSessionId: request.sessionId,
            hostPreference: 'zellij', launchEnv: {}, permissionMode: 'default',
        }),
    });
    const sessionRuntime: AgentRuntime = {
        ...runtime,
        sessions: {
            ...runtime.sessions,
            async open(request, context) {
                native = await runtime.sessions.open(request, context);
                return native;
            },
        },
    };
    const host = createNativeAgentSessionInteractionHostRuntime({ runtime: sessionRuntime,
        services: createClaudeRunFixtureServices(),
        lease: { pluginId: 'happier.agent.claude', pluginVersion: '1.0.0', agentId: 'claude', localAgentId: 'claude',
            occurrenceId: 'claude-terminal-child', isCurrent: () => true },
        options: { cwd: '/tmp/claude-project', runId: 'claude-terminal-child', scope: 'session_owned',
            backendId: 'claude', permissionMode: 'read_only' },
        sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
        createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
    });
    const messages: import('@/agent/core/AgentMessage').AgentMessage[] = [];
    const unsubscribe = host.subscribeMessages(message => messages.push(message));
    const providerSessionId = 'claude-terminal-native';
    // The Agent echoes its launch's Project secret into the result it returns.
    const summary = secret ? `C26_TERMINAL_CHILD_OK ${secret}` : 'C26_TERMINAL_CHILD_OK';
    const text = JSON.stringify({ summary, deliverables: [{ id: 'reply', title: 'C26_TERMINAL_CHILD_OK' }] });
    const releaseLaunch = secret ? registerTranscriptSecret(secret) : undefined;
    let unsubscribeController: (() => void) | undefined;
    try {
        const runId = 'claude-terminal-child';
        const { runtimeId } = await host.provisionRuntime();
        const ctrl: ExecutionRunBackendController = {
            kind: 'backend', controllerOccurrenceId: runId, backend: host, backendSupportsResume: true, runtimeId,
            buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null, cancelled: false,
            turnCount: 0, turnEpoch: 0, turnInFlight: false, turnCancelReason: null, turnCancelEpoch: null,
            admittedLiveInterventions: [], admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
            terminalPromise: Promise.resolve(), resolveTerminal() {},
        };
        const run: ExecutionRunState = { runId, callId: 'terminal-call', sidechainId: 'terminal-sidechain',
            sessionId: 'session-parent', depth: 1, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            backendId: 'claude', instructions: 'Return the marker', permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1 };
        const runs = new Map([[runId, run]]);
        const controllers = new Map([[runId, ctrl]]);
        unsubscribeController = host.subscribeMessages(createExecutionRunControllerMessageHandler({
            ctrl, runId, sidechainId: run.sidechainId, computeSidechainStreamText: value => value,
            sendAcp: async () => {}, parentProvider: 'claude', runs, backendSupportsResume: true,
            writeActivityMarker: async () => {}, getNowMs: () => 2,
        }));
        const execution = executeBoundedBackendRun({ runId, callId: run.callId, sidechainId: run.sidechainId,
            startedAtMs: 1, params: { ...run, localInputId: 'terminal-input' }, controllers, runs, sendAcp: async () => {}, parentProvider: 'claude',
            getNowMs: () => 2, boundedTimeoutMs: null,
            finishRun: async (_id, result) => { runs.set(runId, { ...runs.get(runId)!, ...result }); },
        });
        void execution.catch(() => undefined);
        await vi.waitFor(() => expect(hooks.service.startServer).toHaveBeenCalled());
        const hook = hooks.service.startServer.mock.calls[0]?.[0].onSessionHook;
        if (!hook || !native?.observeSourceTranscript) throw new Error('The real Claude source observer was not opened');
        await hook(providerSessionId, { hook_event_name: 'SessionStart', session_id: providerSessionId,
            source: 'startup', transcript_path: '/tmp/claude-terminal-native.jsonl' });
        await vi.waitFor(() => expect(terminal.service.injectUserPrompt).toHaveBeenCalled());
        const prompt = vi.mocked(terminal.service.injectUserPrompt).mock.calls[0]![1].text;
        await hook(providerSessionId, { hook_event_name: 'UserPromptSubmit', session_id: providerSessionId, prompt });
        expect(boundary.agentRuntime.transcripts.followSource).toHaveBeenCalledWith({ providerSessionId, replay: 'fresh' });
        if (apiError) {
            await native.observeSourceTranscript({ providerSessionId, sourceId: 'terminal-429', row: {
                type: 'assistant', uuid: 'terminal-429', sessionId: providerSessionId,
                isApiErrorMessage: true, apiErrorStatus: 429, apiError: 'long_context_credits_required', error: 'rate_limit',
                message: { role: 'assistant', content: [{ type: 'text', text: 'Usage credits are required for long context.' }] },
            } });
            await execution;
            expect(runs.get(runId)).toMatchObject({
                status: 'failed', error: { code: 'claude_long_context_credits_required', runtimeIssueV1: {
                    source: 'agent_session_error',
                    failureCause: { providerErrorMessage: 'Usage credits are required for long context.' },
                } },
                inputTurns: { last: { inputIds: ['terminal-input'], state: 'failed',
                    error: { code: 'claude_long_context_credits_required' } } },
            });
            expect(runs.get(runId)?.error?.runtimeIssueV1?.usageLimit).toBeUndefined();
            expect(messages.filter(message => message.type === 'model-output')).toEqual([]);
            return;
        }
        for (const [sourceId, row, phase] of [
            ['history', { type: 'assistant', uuid: 'history', sessionId: providerSessionId,
                message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Old reply' }] } }, 'initial_replay'],
            ['sidechain', { type: 'assistant', uuid: 'sidechain', sessionId: providerSessionId, isSidechain: true,
                message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Other child' }] } }],
            ['thinking', { type: 'assistant', uuid: 'thinking', sessionId: providerSessionId,
                message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'Working', signature: 'fixture' }] } }],
            ['compact-summary', { type: 'user', uuid: 'compact-summary', sessionId: providerSessionId,
                isCompactSummary: true, isVisibleInTranscriptOnly: true,
                message: { role: 'user', content: 'Internal context handoff; never assistant speech.' } }],
        ] as const) {
            await native.observeSourceTranscript({ providerSessionId, sourceId, row, ...(phase ? { phase } : {}) });
        }
        expect(messages.filter(message => message.type === 'model-output')).toEqual([]);
        expect(messages).not.toContainEqual(expect.objectContaining({ type: 'status', status: 'stopped' }));
        if (hookFirst) {
            await hook(providerSessionId, { hook_event_name: 'Stop', session_id: providerSessionId, last_assistant_message: text });
            await hook(providerSessionId, { hook_event_name: 'SessionEnd', session_id: providerSessionId, reason: 'prompt_input_exit' });
            expect(messages).not.toContainEqual(expect.objectContaining({ type: 'status', status: 'stopped' }));
        }
        await native.observeSourceTranscript({ providerSessionId, sourceId: 'terminal-final', row: {
            type: 'assistant', uuid: 'terminal-final', sessionId: providerSessionId,
            message: { id: 'native-message', role: 'assistant', stop_reason: hookFirst ? null : 'end_turn', content: [{ type: 'text', text }] },
        } });
        await hook(providerSessionId, { hook_event_name: 'Stop', session_id: providerSessionId, last_assistant_message: text });
        await execution;
        releaseLaunch?.();
        expect(runs.get(runId)).toMatchObject({ status: 'succeeded',
            summary: secret ? `C26_TERMINAL_CHILD_OK ${TRANSCRIPT_SECRET_REDACTED}` : 'C26_TERMINAL_CHILD_OK',
            inputTurns: { last: { inputIds: ['terminal-input'], state: 'completed' } } });
        if (secret) expect(JSON.stringify(runs.get(runId))).not.toContain(secret);
        expect(ctrl.turnInFlight).toBe(false);
        expect(ctrl.turnCount).toBe(1);
        expect(messages.filter(message => message.type === 'model-output')).toEqual([
            expect.objectContaining({ type: 'model-output', fullText: text }),
        ]);
    } finally { releaseLaunch?.(); unsubscribeController?.(); unsubscribe(); await host.dispose(); }
});

it.each([
    { streamed: true, quota: false }, { streamed: false, quota: false }, { streamed: false, quota: true },
    { streamed: true, quota: false, secret: 'synthetic-long-lived-project-value' },
])('retains Claude SDK text and refuses a terminal provider quota despite trailing success ($streamed, quota=$quota)', async ({ streamed, quota, secret }) => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-claude-run-text-'));
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    reloadConfiguration();
    const sdk = createSdkExecFixture();
    const boundary = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service);
    // Only the vendor process/stdio boundary is replaced. SDK decoding, native
    // Run events, host accumulation and completed-input publication are real.
    const exec = {
        readEnvironment: () => ({}),
        systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'claude-cli' }, executablePath: '/managed/claude' }) },
        clients: { spawn: async () => {
            const handle = await sdk.service.spawnClient({ launch: { kind: 'agent-cli', agentId: 'claude' },
                transport: { kind: 'stdio', framing: { kind: 'strict-lf-json' } }, protocol: { kind: 'json-stream' } });
            return {
                client: { subscribe: (listener: (record: unknown) => void | Promise<void>) => ({ dispose: handle.client.subscribe(listener) }),
                    write: async (record: unknown) => { await handle.client.writeRecord(record); } },
                process: { write: async () => undefined, dispose: async () => { await handle.dispose(); } },
                wait: async () => { const result = await handle.process.exit; return {
                    termination: { observed: { kind: 'exit', exitCode: result.exitCode ?? 0 }, requestedBy: { kind: 'none' } },
                    stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
                }; },
                dispose: async () => { await handle.dispose(); },
            };
        } },
    } as unknown as ExecService;
    const runtime = createClaudeNativeRuntime({
        openSession: async () => { throw new Error('Detached work must not open a Session'); },
        resolveSupportsEffort: async () => false, resolveSupportsSystemPromptSnapshotOff: async () => false,
    });
    const runId = 'claude-text-run';
    const context = {
        scope: { kind: 'execution_run', executionRunId: runId },
        executionRun: { id: runId, services: { hooks: boundary.agentRuntime.sessionHooks,
            fileFollow: boundary.agentRuntime.transcripts.fileFollow, toolExecution: boundary.agentRuntime.toolExecution } },
        services: {
            exec,
            logger: boundary.logger,
            settings: boundary.settings,
            storage: boundary.storage,
            interactions: createUnavailablePluginServices().interactions,
        },
        protocols: {}, signal: new AbortController().signal,
    } as unknown as AgentExecutionRunRuntimeContextV1;
    const host = createNativeAgentExecutionRunHostRuntime({ runtime, openRun: (runtime.sessions?.open as AgentConversationOpener | undefined),
        lease: { pluginId: 'happier.agent.claude', pluginVersion: '1.0.0', agentId: 'claude', localAgentId: 'claude',
            occurrenceId: 'claude-text-occurrence', isCurrent: () => true },
        options: { cwd: directory, runId, scope: 'detached', backendId: 'claude', permissionMode: 'read_only',
            start: { intent: 'agent', runClass: 'long_lived', retentionPolicy: 'resumable' } },
        createExecutionRunContext: async () => ({ context, async dispose() {} }),
        supportsResume: true,
    });
    const { runtimeId } = await host.provisionRuntime();
    const ctrl: ExecutionRunBackendController = {
        kind: 'backend', controllerOccurrenceId: 'claude-text-controller', backend: host, backendSupportsResume: true, runtimeId,
        buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null, cancelled: false,
        turnCount: 0, turnEpoch: 0, turnInFlight: false, turnCancelReason: null, turnCancelEpoch: null,
        admittedLiveInterventions: [], admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
        terminalPromise: Promise.resolve(), resolveTerminal() {},
    };
    const run: ExecutionRunState = { runId, callId: 'call', sidechainId: 'sidechain', sessionId: null, depth: 0,
        intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, backendId: 'claude', instructions: '',
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
        status: 'running', startedAtMs: 1 };
    const runs = new Map([[runId, run]]);
    const controllers = new Map([[runId, ctrl]]);
    const unsubscribe = host.subscribeMessages(createExecutionRunControllerMessageHandler({
        ctrl, runId, sidechainId: run.sidechainId, computeSidechainStreamText: text => text,
        sendAcp: async () => {}, parentProvider: 'claude', runs, backendSupportsResume: true,
        writeActivityMarker: async () => {}, getNowMs: () => 2,
    }));
    const text = quota ? "You've hit your weekly limit · resets Nov 10, 9pm (Europe/Amsterdam)"
        : secret ? `BACKGROUND ${secret} DONE` : 'BACKGROUND DONE';
    // Streamed deltas split the echoed secret; the stored result must still hold none of it.
    const deltas = secret ? [text.slice(0, 20), text.slice(20)] : ['BACKGROUND ', 'DONE'];
    const releaseLaunch = secret ? registerTranscriptSecret(secret) : undefined;
    try {
        const admission = await sendBackendLongLivedRun({ runId, params: { message: 'Return the marker', localInputId: 'exact-input' },
            runs, controllers, maxTurns: null, getNowMs: () => 2,
            finishRun: async () => {}, sendAcp: async () => {}, parentProvider: 'claude',
            writeActivityMarker: async () => {},
        });
        expect(admission, JSON.stringify(admission)).toEqual({ ok: true });
        if (streamed) {
            for (const delta of deltas) {
                await sdk.emit({ type: 'stream_event', uuid: `delta-${delta}`, session_id: 'native-claude', parent_tool_use_id: null,
                    event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: delta } } });
            }
            await vi.waitFor(() => expect(ctrl.buffer).toBe(text));
        }
        await sdk.emit({ type: 'assistant', uuid: 'assistant-row', session_id: 'native-claude', parent_tool_use_id: null,
            ...(quota ? { isApiErrorMessage: true, apiError: 'usage_limit_reached', resetsAt: 1_794_340_800 } : {}),
            message: { id: 'native-message', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
        await sdk.emit({ type: 'result', subtype: 'success', is_error: false, session_id: 'native-claude', uuid: 'result-row',
            result: text, num_turns: 1, total_cost_usd: 0, duration_ms: 10, duration_api_ms: 8 });
        await vi.waitFor(() => expect(runs.get(runId)?.inputTurns?.last).toBeDefined());
        releaseLaunch?.();
        const response = ExecutionRunGetResponseSchema.parse({ run: runs.get(runId) });
        if (quota) {
            expect(response.run).toMatchObject({ error: { runtimeIssueV1: {
                source: 'usage_limit', usageLimit: { resetAtMs: 1_794_340_800_000 },
            } } });
            expect(response.run.inputTurns?.last).toMatchObject({ inputIds: ['exact-input'], state: 'failed' });
            expect(response.run.inputTurns?.last).not.toHaveProperty('result');
        } else {
            expect(response.run.inputTurns?.last).toMatchObject({ inputIds: ['exact-input'], state: 'completed', result: { kind: 'text',
                value: secret ? `BACKGROUND ${TRANSCRIPT_SECRET_REDACTED} DONE` : text } });
            if (secret) expect(JSON.stringify(runs.get(runId))).not.toContain(secret);
        }
    } finally {
        releaseLaunch?.();
        unsubscribe();
        await host.dispose();
        await rm(directory, { recursive: true, force: true });
    }
});
