import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { createDeferred, createSessionFixture, createSessionMessagesFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import type { Message } from '@happier-dev/session-core/messages';
import {
    createRetainedVoiceAgentRpcBoundary, createStandaloneVoicePolicyHarness, prepareStandaloneVoicePolicyHarness,
} from '@/dev/testkit/harness/standaloneVoicePolicyHarness';
import { createSessionPendingHttpBoundary } from '@/dev/testkit/harness/sessionPendingHttpBoundary';
import {
    ExecutionRunTurnStreamStartRequestSchema, ExecutionRunTurnStreamStartV2RequestSchema, ExecutionRunTurnStreamReadRequestSchema,
    ExecutionRunTurnStreamStartResponseSchema, ExecutionRunTurnStreamReadResponseSchema, ExecutionRunTurnStreamCancelRequestSchema,
    type ExecutionRunTurnStreamEvent,
} from '@happier-dev/protocol/execution/runs/streaming';
import { ExecutionRunEnsureOrStartRequestSchema, ExecutionRunGetRequestSchema, ExecutionRunPublicStateSchema, ExecutionRunStopRequestSchema } from '@happier-dev/protocol/execution/runs/index';
import { AgentRuntimeFacetsV1Schema } from '@happier-dev/protocol/sessions/metadata/agentRuntimeFacetsV1';
import { convertBackendTargetRefV2ToV1, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { COMPUTER_INPUT_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { ComputerActionResultV1Schema } from '@happier-dev/protocol/computer/v1';
import { getVoiceActionFunctionTool, type VoiceAssistantAction } from '@happier-dev/protocol/voice/actions';
import { readVoiceAgentActionEffectId } from '@/voice/agent/types';
import * as z from 'zod/v4-mini';

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
const route = vi.hoisted(() => ({ segments: ['(app)', 'settings', 'voice'], pathname: '/settings/voice' }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    segments: () => route.segments, pathname: () => route.pathname, params: {},
}).module);
await prepareStandaloneVoicePolicyHarness();
let disposeStreamingFixture: (() => Promise<void>) | undefined;
afterEach(async () => {
    // Retire the real Run while Account HTTP/currentness is still installed;
    // the global afterEach resets those boundaries before onTestFinished.
    standardCleanup();
    try { await disposeStreamingFixture?.(); }
    finally { disposeStreamingFixture = undefined; }
});

async function createStreamingFixture(options: Readonly<{ streaming?: boolean; target?: boolean | 'available'; targetWithoutTerminal?: boolean; namedRecipients?: boolean; persistent?: boolean; resumabilityMode?: 'replay'; idleTtlSeconds?: number; staleRpc?: boolean; bootstrapReceipt?: boolean; beforePendingRequest?: (path: string, init?: RequestInit) => void; daemon?: Awaited<ReturnType<typeof createPictureTurnDaemon>>; handleRequest?: (path: string, init?: RequestInit) => Promise<Response | null> }> = {}) {
    const starts: Array<ReturnType<typeof ExecutionRunTurnStreamStartRequestSchema.parse>> = [];
    const reads: Array<ReturnType<typeof ExecutionRunTurnStreamReadRequestSchema.parse>> = [];
    let events: ExecutionRunTurnStreamEvent[] = [{ t: 'done', assistantText: 'assistant reply', actions: [] }];
    let preparedInstructionsFor: ReturnType<typeof ExecutionRunTurnStreamReadResponseSchema.parse>['preparedInstructionsFor'];
    let beforeRead: (() => void) | undefined;
    let nextStartError: Readonly<{ error: string; errorCode: string }> | null = null;
    let transcript: NonNullable<ReturnType<typeof ExecutionRunEnsureOrStartRequestSchema.parse>['start']>['transcript'];
    const rpc = await createRetainedVoiceAgentRpcBoundary({ runId: 'streaming-run',
        onRpc(method, input) {
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START
                || method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1) {
                const start = ExecutionRunEnsureOrStartRequestSchema.parse(input).start;
                if (start) transcript = start.transcript;
            }
        },
        async handleOtherRpc(method, input) {
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START
                || method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2) {
                const request = method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2
                    ? ExecutionRunTurnStreamStartV2RequestSchema.parse(input)
                    : ExecutionRunTurnStreamStartRequestSchema.parse(input);
                starts.push(request);
                if (rpc.readRetainedRun()?.runId !== request.runId) {
                    return { ok: false, error: 'execution_run_not_found', errorCode: 'execution_run_not_found' };
                }
                if (nextStartError) {
                    const error = nextStartError;
                    nextStartError = null;
                    return { ok: false, ...error };
                }
                return ExecutionRunTurnStreamStartResponseSchema.parse({ streamId: 'streaming-turn' });
            }
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ) {
                reads.push(ExecutionRunTurnStreamReadRequestSchema.parse(input));
                beforeRead?.();
                return ExecutionRunTurnStreamReadResponseSchema.parse({
                    streamId: 'streaming-turn', events, nextCursor: events.length, done: true,
                    ...(preparedInstructionsFor ? { preparedInstructionsFor } : {}),
                });
            }
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL) return { ok: true };
            throw new Error(`Unexpected streaming daemon method: ${method}`);
        },
    });
    const target = createSessionFixture({ id: 'streaming-target', active: true, activeAt: Date.now(), metadata: {
        ...createSessionFixture().metadata!, flavor: options.targetWithoutTerminal ? 'codex' : 'claude', summary: { text: options.namedRecipients ? 'Cedar' : 'STREAMING_TARGET_SENTINEL', updatedAt: 1 },
        path: '/private/STREAMING_PATH_SENTINEL', agentRuntimeCapabilitiesV1: { localControl: options.targetWithoutTerminal ? null : { supported: true } },
    } });
    const pending = options.daemon ? createSessionPendingHttpBoundary('voice-parent') : null;
    const fixture = await createStandaloneVoicePolicyHarness({
        ...(pending ? { capabilities: { session: { pendingInput: { protocolVersion: 1 } } }, async handleRequest(path: string, init?: RequestInit) {
            options.beforePendingRequest?.(path, init);
            const response = pending.handle(new URL(path, 'https://voice.test'), init);
            if (response) return response;
            const additional = await options.handleRequest?.(path, init);
            if (additional) return additional;
            const [, localId] = /^\/v2\/sessions\/voice-parent\/pending\/([^/]+)\/delivery\/handled$/.exec(path) ?? [];
            if (init?.method !== 'POST' || !localId || !pending.enqueued.has(localId)) return null;
            // The Home moves the words from the waiting line into the transcript here, not before.
            options.daemon!.transcriptWords.push(JSON.stringify(pending.enqueued.get(localId)!.content));
            return Response.json({});
        } } : {}),
        mode: 'off', sessions: [
            ...(options.target ? [target] : []),
            ...(options.namedRecipients ? ['Willow', 'Birch'].map(name => createSessionFixture({
                ...target, id: name.toLowerCase(), metadata: { ...target.metadata!, summary: { text: name, updatedAt: 1 } },
            })) : []),
            ...(options.staleRpc ? [createSessionFixture({ id: 'current-resume-publication', metadata: {
                ...createSessionFixture().metadata!,
                agentRuntimeFacetsV1: AgentRuntimeFacetsV1Schema.parse({ v: 1, transcriptSource: { supported: true, followLeaseSupported: true } }),
            } })] : []),
        ],
        existingSession: { metadata: { ...createSessionFixture().metadata!, flavor: 'claude',
            agentRuntimeCapabilitiesV1: { localControl: { supported: true } },
            ...(!options.staleRpc ? { agentRuntimeFacetsV1: AgentRuntimeFacetsV1Schema.parse({ v: 1, transcriptSource: { supported: true, followLeaseSupported: true } }) } : {}),
        } },
        async dispatch(method, input) {
            if (options.daemon) return options.daemon.dispatch(method, input);
            const result = await rpc.dispatch(method, input);
            if (options.bootstrapReceipt && (method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START
                || method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1)
                && ExecutionRunEnsureOrStartRequestSchema.parse(input).start) {
                const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
                if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Missing bootstrap response');
                return { ...result, preparedInstructionsFor: {
                    serverId: captureActiveServerAccountScopeLifetime()!.scope.serverId, sessionId: target.id } };
            }
            // The external daemon projects the transcript admitted in the actual
            // Ensure request; the initializer's handle is never reconstructed.
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_GET && result && typeof result === 'object' && 'run' in result) {
                return { ...result, run: ExecutionRunPublicStateSchema.parse({
                    ...ExecutionRunPublicStateSchema.parse(result.run), transcript,
                }) };
            }
            return result;
        },
    });
    let active: Awaited<ReturnType<typeof fixture.activateLocalAgent>> | null = null;
    disposeStreamingFixture = async () => {
        try {
            await active?.dispose();
            if (active) expect(rpc.readRetainedRun()).toBeNull();
        }
        finally { await fixture.dispose(); await options.daemon?.dispose(); }
    };
    const { storage } = await import('@/sync/domains/state/storage');
    const { normalizeVoiceSettingsLocalDelta } = await import('@/sync/domains/settings/voiceSettingsPersistence');
    const { readLocalConversationVoiceSettings, writeVoiceProviderSettingsConfig } = await import('@/sync/domains/settings/voiceSettings');
    const local = readLocalConversationVoiceSettings(storage.getState().settings.voice);
    storage.getState().applySettingsLocal(normalizeVoiceSettingsLocalDelta({ voice: writeVoiceProviderSettingsConfig(storage.getState().settings.voice, 'local_conversation', {
        ...local, streaming: { ...local.streaming, enabled: options.streaming !== false },
        ...(options.daemon ? { tts: { ...local.tts, autoSpeakReplies: false } } : {}),
        agent: { ...local.agent, resumabilityMode: options.resumabilityMode ?? 'provider_resume',
            idleTtlSeconds: options.idleTtlSeconds ?? local.agent.idleTtlSeconds,
            transcript: { ...local.agent.transcript, persistenceMode: options.persistent ? 'persistent' : 'ephemeral' } },
    }) }, storage.getState().settings));
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Streaming Account lifetime unavailable');
    // The harness eagerly initializes a Run without a runtime callback. Retire
    // it so this attempt observes a real bootstrap, rather than an Ensure-only
    // adoption that cannot report newly delivered instructions.
    if (options.bootstrapReceipt) await rpc.dispatch(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId: 'streaming-run' });
    active = await fixture.activateLocalAgent(options.target === true ? { serverId: lifetime.scope.serverId, sessionId: target.id } : null);
    const { voiceAgentSessions: transport } = await import('@/voice/agent/voiceAgentSessions');
    const { VOICE_AGENT_GLOBAL_SESSION_ID: controlSessionId } = await import('@/voice/agent/voiceAgentGlobalSessionId');
    return {
        starts, reads, rpc, transport, controlSessionId, fixture, storage, binding: active.binding, pending,
        setEvents(value: ExecutionRunTurnStreamEvent[]) { events = value; },
        setPreparedInstructionsFor(value: NonNullable<typeof preparedInstructionsFor>) { preparedInstructionsFor = value; },
        beforeRead(callback: () => void) { beforeRead = callback; },
        rejectNextStart(error: string, errorCode: string) { nextStartError = { error, errorCode }; },
        setPrivacy(currentUiContextMode: 'automatic' | 'on_demand' | 'off') {
            const voice = storage.getState().settings.voice;
            act(() => storage.getState().applySettingsLocal(normalizeVoiceSettingsLocalDelta({ voice: { ...voice, privacy: { ...voice.privacy, currentUiContextMode } } }, storage.getState().settings)));
        },
    };
}

async function mountAutomaticUiContext() {
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const credentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl);
    if (!credentials) throw new Error('Current UI requires the actual restored Account');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
    const { CurrentUiContextProvider, useOptionalCurrentUiContextReader, usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
    const { createCurrentUiContextAutomaticUpdateProjector } = await import('@/voice/context/voiceHooks');
    const current: { reader: ReturnType<typeof useOptionalCurrentUiContextReader> } = { reader: null };
    const enrichment = { entity: { kind: 'streaming_ui', label: 'PRIVATE_UI_ENTITY_SENTINEL' }, commands: [] };
    function Publication() {
        usePublishCurrentUiContext(enrichment);
        current.reader = useOptionalCurrentUiContextReader();
        return null;
    }
    const tree = () => React.createElement(InjectedAuthProvider, { credentials, children:
        React.createElement(MainAppTabStateProvider, { children: React.createElement(AppPaneProvider, { children:
            React.createElement(CurrentUiContextProvider, { children: React.createElement(PluginSurfaceFocusEligibilityProvider,
                { active: true, currentUiContextActive: true, children: React.createElement(Publication) }) }) }) }) });
    route.segments = ['(app)', 'settings', 'voice'];
    route.pathname = '/settings/voice';
    const screen = await renderScreen(tree());
    onTestFinished(screen.unmount);
    const projector = createCurrentUiContextAutomaticUpdateProjector();
    const read = () => {
        const snapshot = current.reader?.readCurrentUiContext();
        if (!snapshot) throw new Error('Mounted Current UI producer unavailable');
        expect(snapshot.entity?.label).toBe('PRIVATE_UI_ENTITY_SENTINEL');
        const update = projector.project(snapshot);
        if (!update) throw new Error('Current UI projection did not change');
        projector.markDelivered(update);
        return update;
    };
    return {
        read,
        async navigate() {
            route.segments = ['(app)', 'settings', 'voice', 'advanced'];
            route.pathname = '/settings/voice/advanced';
            await screen.update(tree());
            return read();
        },
    };
}

async function createPictureTurnDaemon(imageInput: 'supported' | 'unsupported') {
    const { VoiceAgentManager } = await import('../../../../../cli/src/agent/voice/agent/VoiceAgentManager');
    const { bindDirectVoiceTurn } = await import('../../../../../cli/src/agent/voice/agent/directVoiceTurn');
    const { bindBackgroundTaskGeneration } = await import('../../../../../cli/src/providers/broker/backgroundTaskRequest');
    const { createBackgroundTaskRuntime } = await import('../../../../../cli/src/agent/runtime/bridges/executionRun/runtime/backgroundTaskRuntime');
    const { startExecutionRun } = await import('../../../../../cli/src/agent/runtime/bridges/executionRun/startExecutionRun');
    const { ensureExecutionRun } = await import('../../../../../cli/src/agent/runtime/bridges/executionRun/ensureExecutionRun');
    const { stopExecutionRun } = await import('../../../../../cli/src/agent/runtime/bridges/executionRun/executionRunStop');
    const { projectExecutionRunHostLoss, projectIdleEndedExecutionRun, projectRetainedExecutionRunState } = await import('../../../../../cli/src/agent/runtime/bridges/executionRun/retainedState');
    const { projectExecutionRunPublicState } = await import('../../../../../cli/src/agent/runtime/bridges/executionRun/publicState');
    const { startVoiceAgentTurnStream, readVoiceAgentTurnStream, cancelVoiceAgentTurnStream } = await import('../../../../../cli/src/agent/runtime/bridges/executionRun/voiceAgentTurnStreams');
    const bodies: Array<{ input: Array<Record<string, unknown>>; tools?: Array<{ name: string; parameters: Record<string, unknown> }> }> = [];
    let previousPeer: 'app' | 'computer' | undefined;
    // The pre-annotation 0.3 request accepted outer extensions, with a closed image item.
    const previousPictureRequest = z.looseObject({
        images: z.optional(z.array(z.strictObject({
            kind: z.literal('image'),
            mimeType: z.templateLiteral(['image/', z.string().check(z.regex(/^[a-zA-Z0-9][a-zA-Z0-9.+-]*$/))]),
            base64: z.string().check(z.minLength(1), z.base64()),
        }))),
    });
    /** What the provider does for the next requests; an unscripted request gets the plain answer. */
    const script: Array<(signal: AbortSignal | null | undefined) => Promise<Readonly<
        { callId: string; action: VoiceAssistantAction } | { callId: string; name: string; arguments: unknown }
    > | Response | void>> = [];
    const generate = bindBackgroundTaskGeneration({
        route: { kind: 'openai_responses', path: '/v1/responses' },
        modelId: 'vision-model',
        imageInput,
        async request(_path, init) {
            bodies.push(JSON.parse(String(init.body)));
            const call = await script.shift()?.(init.signal);
            if (call instanceof Response) return call;
            const text = 'Answer from the provider.';
            const events = call ? [{ type: 'response.completed', response: { output: [{ type: 'function_call', call_id: call.callId,
                name: 'name' in call ? call.name : getVoiceActionFunctionTool().name,
                arguments: JSON.stringify('arguments' in call ? call.arguments : call.action) }] } }] : [
                { type: 'response.output_text.delta', delta: text },
                { type: 'response.completed', response: {
                    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
                } },
            ];
            return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), {
                headers: { 'content-type': 'text/event-stream' },
            });
        },
    });
    const createRuntime = ({ runId }: { runId?: string }) =>
        createBackgroundTaskRuntime(runId!, generate, bindDirectVoiceTurn(generate.createStreaming!, generate.imageDestination));
    const runs: Parameters<typeof startExecutionRun>[0]['runs'] = new Map();
    const controllers: Parameters<typeof startExecutionRun>[0]['controllers'] = new Map();
    const createManager = () => new VoiceAgentManager({
        createRuntime: () => { throw new Error('Expected the admitted Run runtime'); },
        async onIdleReaped(id) {
            runs.set(id, { ...runs.get(id)!, ...projectIdleEndedExecutionRun(2) });
            controllers.delete(id);
        },
    });
    let manager = createManager();
    const bridge = {
        runs, controllers, get voiceAgentManager() { return manager; }, getNowMs: () => 1, writeActivityMarker: async () => {},
    };
    type TranscriptWriter = NonNullable<Parameters<typeof startVoiceAgentTurnStream>[0]['transcriptWriter']>;
    const transcript: Parameters<TranscriptWriter['commitVoiceAgentTranscriptTurn']>[0][] = [];
    const assistantHistory: Array<{ text: string; localId: string; meta: Record<string, unknown> }> = [];
    const transcriptWriter: TranscriptWriter = {
        async commitVoiceAgentTranscriptTurn(turn) {
            transcript.push(turn);
            return { persisted: true, delivered: true };
        },
        async appendAssistantTextCommitted(text, options) {
            assistantHistory.push({ text, ...options });
            return { persisted: true, delivered: true };
        },
    };
    const runNotFound = { ok: false, error: 'execution_run_not_found', errorCode: 'execution_run_not_found' } as const;
    /** The person's words in the Home's transcript, and what of them each new Run could read as past conversation. */
    const transcriptWords: string[] = [];
    const pastWordsByStart: string[][] = [];
    let runId: string;
    let turnsUntilRunIsLost: number | undefined;
    let restartsBeforeNextRead: { record: 'kept' | 'gone' | 'away'; after?: Promise<void> } | null = null;
    let homeAway = false;
    let loseOpenRequests = () => {};
    /** The computer's process is replaced: only the retained record survives, ended as the next process ends it. */
    const restart = async (record: 'kept' | 'gone' = 'kept') => {
        const lost = projectExecutionRunHostLoss({ ownerPid: 1, state: projectRetainedExecutionRunState(runs.get(runId)!) }, 2);
        await manager.dispose();
        controllers.clear();
        if (record === 'kept') runs.set(runId, lost.state);
        else runs.delete(runId);
        manager = createManager();
    };
    return {
        bodies,
        script,
        usePreviousPeer(peer: 'app' | 'computer') { previousPeer = peer; },
        transcriptWords,
        pastWordsByStart,
        transcript,
        assistantHistory,
        /** The Run ends on its computer between the next turn and the one after it, without the App knowing. */
        loseRunBeforeNextTurn() { turnsUntilRunIsLost = 1; },
        readRunId: () => runId,
        readRunStatus: () => runs.get(runId)?.status,
        restart,
        /** The computer restarts after it accepted the turn and before the App reads the answer. */
        restartBeforeNextRead(record: 'kept' | 'gone' | 'away', after?: Promise<void>) { restartsBeforeNextRead = { record, after }; },
        /** The App loses its Home while the computer works on; an open read ends and nothing passes until it is back. */
        loseHome() { homeAway = true; loseOpenRequests(); },
        returnHome() { homeAway = false; },
        async dispatch(method: string, input: unknown): Promise<unknown> {
            const lost = { ok: false, error: 'Socket not connected', errorCode: 'RPC_TRANSPORT_UNAVAILABLE' } as const;
            if (homeAway) return lost;
            return await Promise.race([this.answer(method, input),
                new Promise<typeof lost>(resolve => { const previous = loseOpenRequests; loseOpenRequests = () => { previous(); resolve(lost); }; })]);
        },
        async answer(method: string, input: unknown): Promise<unknown> {
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START
                || method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1) {
                const request = ExecutionRunEnsureOrStartRequestSchema.parse(input);
                if (request.runId && !request.start) {
                    const ensured = await ensureExecutionRun({ ...bridge, runId: request.runId, params: { resume: request.resume },
                        budgetRegistry: null, createRuntime, sendAcp: async () => {}, parentProvider: 'claude', streamedTranscriptSession: null });
                    const { callId, sidechainId } = runs.get(request.runId) ?? {};
                    return ensured.ok ? { ok: true, runId: request.runId, callId, sidechainId, created: false } : ensured;
                }
                const retained = controllers.has(runId) ? runs.get(runId) : undefined;
                if (retained) return { ok: true, runId, callId: retained.callId, sidechainId: retained.sidechainId, created: false };
                if (!request.start?.backendTarget) throw new Error('Expected the App to start a Voice Run with a backend target');
                if (request.start.replay) pastWordsByStart.push([...transcriptWords]);
                const backendTarget = convertBackendTargetRefV2ToV1(readBackendTargetRefV2(request.start.backendTarget));
                const started = await startExecutionRun({
                    ...bridge,
                    params: {
                        ...request.start, backendTarget, sessionId: 'picture-session',
                        readNativeOfferedModel: async ({ modelId }) => ({ id: modelId, name: modelId }),
                    },
                    parentProvider: 'claude', createRuntime, sendAcp: async () => {}, streamedTranscriptSession: null,
                    budgetRegistry: null, enqueueMarkerWrite: async () => {}, finishRun: async () => {},
                    executeBoundedRun: async () => {}, send: async () => ({ ok: true }),
                });
                runId = started.runId;
                return { ...started, ok: true, created: true };
            }
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) {
                const requestedId = ExecutionRunGetRequestSchema.parse(input).runId;
                const run = runs.get(requestedId);
                if (!run) return runNotFound;
                const controller = controllers.get(requestedId) ?? null;
                return { run: { ...projectExecutionRunPublicState(run, controller),
                    voiceImageDestination: controller ? manager.getImageDestination(requestedId) : undefined } };
            }
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START || method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2) {
                if (previousPeer) {
                    if (previousPeer === 'computer') previousPictureRequest.parse(input);
                    // The older receiver only forwarded pixels, and the older sender only supplied pixels.
                    const { imageAnnotations: _ignored, ...legacyTurn } = input as Record<string, unknown>;
                    input = legacyTurn;
                }
                const params = method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2
                    ? ExecutionRunTurnStreamStartV2RequestSchema.parse(input)
                    : ExecutionRunTurnStreamStartRequestSchema.parse(input);
                if (turnsUntilRunIsLost !== undefined && turnsUntilRunIsLost-- === 0) {
                    await manager.stop({ voiceAgentId: runId });
                    runs.delete(runId);
                    controllers.delete(runId);
                }
                return await startVoiceAgentTurnStream({ ...bridge, runId: params.runId, transcriptWriter, params });
            }
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ) {
                const params = ExecutionRunTurnStreamReadRequestSchema.parse(input);
                if (restartsBeforeNextRead) {
                    const { record, after } = restartsBeforeNextRead;
                    restartsBeforeNextRead = null;
                    if (after) await after;
                    // Not back yet: the Home answers for it.
                    if (record === 'away') return { ok: false, error: 'RPC method not available', errorCode: 'RPC_METHOD_NOT_AVAILABLE' };
                    await restart(record);
                }
                return await readVoiceAgentTurnStream({ ...bridge, runId: params.runId, transcriptWriter, params });
            }
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL) {
                const params = ExecutionRunTurnStreamCancelRequestSchema.parse(input);
                return await cancelVoiceAgentTurnStream({ ...bridge, runId: params.runId, params });
            }
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST) return { runs: [] };
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP) {
                return await stopExecutionRun({ ...bridge, runId: ExecutionRunStopRequestSchema.parse(input).runId, async finishRun(id, terminal) {
                    runs.set(id, { ...runs.get(id)!, ...terminal });
                } });
            }
            throw new Error(`Unexpected Voice daemon method: ${method}`);
        },
        dispose: () => manager.dispose(),
    };
}

async function createSharedPictureFixture(imageInput: 'supported' | 'unsupported', target: boolean | 'available' = false, persistent = true, resumabilityMode?: 'replay', idleTtlSeconds?: number) {
    const daemon = await createPictureTurnDaemon(imageInput);
    const f = await createStreamingFixture({ daemon, persistent, target, resumabilityMode, idleTtlSeconds });
    const voiceImageDestination = imageInput === 'supported' ? 'vision-model' : undefined;
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { getRegisteredVoiceVisualFeature, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
    const snapshot = { adapterId: 'local_conversation', sessionId: f.controlSessionId, status: 'connected', mode: 'listening', canStop: true } as const;
    setVoiceSessionSnapshot(snapshot, f.binding, { accountScope: lifetime.scope, conversationScope: null });
    const visual = await getRegisteredVoiceVisualFeature();
    if (!visual?.available) throw new Error('Expected the installed visual feature');
    const feature = visual;
    let failPictureRead = false;
    vi.stubGlobal('Path2D', class {});
    vi.stubGlobal('Image', class {
        onload?: () => void;
        onerror?: () => void;
        uri = '';
        set src(uri: string) {
            this.uri = uri;
            if (failPictureRead) this.onerror?.();
            else this.onload?.();
        }
    });
    vi.stubGlobal('OffscreenCanvas', class {
        private drewMark = false;
        private drewCover = false;
        private sourceUri = '';
        getContext() {
            return { drawImage: (image: { uri?: string }) => { this.sourceUri = image.uri ?? this.sourceUri; }, translate() {}, save() {}, restore() {},
                stroke: () => { this.drewMark = true; }, fillRect: () => { this.drewCover = true; } };
        }
        async convertToBlob() {
            const bytes = this.drewMark && this.drewCover
                ? (this.sourceUri.endsWith('CA==') ? Uint8Array.of(4, 5, 6) : Uint8Array.of(1, 2, 3))
                : Uint8Array.of(9);
            return new Blob([bytes], { type: 'image/png' });
        }
    });
    const signal = new AbortController().signal;
    const { useMachineComputerVoiceShare } = await import('@/components/computer/useMachineComputerVoiceShare');
    const { Modal } = await import('@/modal');
    const { t } = await import('@/text');
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    function ComputerShare() {
        return useMachineComputerVoiceShare({
            feature,
            scope: { machineId: 'remote', source: { kind: 'machine-person', personId: lifetime.scope.accountId } },
            accountLifetime: lifetime,
            selection: {
                sourceId: 'screen', provider: 'cua', selectedTarget: { kind: 'display', displayId: 'display' },
                access: 'see', consentGranted: true, approvalDisplay: { machineDisplayName: 'Remote', requiresTargetSelection: false },
            },
            targetTitle: 'Display',
            async execute() { throw new Error('Unexpected Computer action while sharing a held picture'); },
        }).controls;
    }
    const screen = await renderScreen(React.createElement(ComputerShare));
    const setPersonDrawing = (drawing: boolean) => visual.readComputerShare()?.marks.setPersonDrawing(drawing);
    const markHeldPicture = (base64 = 'CQ==', covered = true) => {
        const sharedScreen = visual.readComputerShare();
        if (!sharedScreen) throw new Error('Expected the shared screen');
        const picture = { id: base64, image: { width: 4, height: 2, scale: 1 }, uri: `data:image/png;base64,${base64}` };
        sharedScreen.marks.present(picture);
        sharedScreen.marks.update(picture, 'person', [
            { id: 'circle', kind: 'ellipse', color: 'blue', size: 'm', rect: { x: 0, y: 0, width: 1, height: 1 } },
            ...(covered ? [{ id: 'cover', kind: 'blur', size: 'm', rect: { x: 3, y: 0, width: 1, height: 1 } } as const] : []),
        ]);
    };
    const share = async () => {
        const asked = confirm.mock.calls.length;
        await screen.pressByTestIdAsync('computer-voice-share');
        await vi.waitFor(() => expect(confirm.mock.calls.length).toBe(asked + 1));
        const body = confirm.mock.lastCall?.[1];
        expect(body).toContain(voiceImageDestination
            ? t('computerUse.picker.accessSeeHint', { agent: voiceImageDestination })
            : t('computerUse.picker.voiceShareTextOnly', { agent: t('settingsVoice.mode.local') }));
        await vi.waitFor(() => expect(visual.readComputerShare()).toBeTruthy());
        markHeldPicture();
    };
    const ask = (text: string) => f.transport.sendTurn(f.controlSessionId, text, { signal, turnOrigin: 'person', includeSharedPicture: true });
    const { submitVoiceComposerText } = await import('@/voice/binding/submitVoiceComposerText');
    const type = (text: string) => submitVoiceComposerText({
        conversationSessionId: f.binding.conversationSessionId, text, accountScope: lifetime.scope, isCurrent: lifetime.isCurrent,
    });
    const { sendVoiceTextTurn } = await import('@/voice/local/sendVoiceTextTurn');
    const { createVoicePlaybackController } = await import('@/voice/runtime/playback/VoicePlaybackController');
    const playbackController = createVoicePlaybackController();
    const say = (userText: string, turnSignal = signal) => sendVoiceTextTurn({
        sessionId: f.controlSessionId, settings: f.storage.getState().settings, userText,
        playbackController, voiceAgentSessions: f.transport, signal: turnSignal,
    });
    return {
        daemon, share, markHeldPicture, setPersonDrawing, ask, type, say, pending: f.pending!,
        shareQuestions: () => confirm.mock.calls.length,
        readShownPicture: () => visual.readComputerShare()?.marks.read(),
        transport: f.transport, controlSessionId: f.controlSessionId,
        /** What Retry asks of the Agent before the person can speak. */
        retry: () => f.transport.ensureRunningAndMaybeWelcome(f.controlSessionId),
        chooseTarget: { callId: 'call_target', action: { t: 'setPrimaryActionSession',
            args: { serverId: lifetime.scope.serverId, sessionId: 'streaming-target' } } } as const,
        queueContext: (text: string) => f.transport.appendAttemptContextUpdate(f.controlSessionId, text),
        failNextPictureRead: () => { failPictureRead = true; },
        stopSharing: () => screen.pressByTestIdAsync('computer-voice-stop'),
        async close() {
            await screen.unmount();
            confirm.mockRestore();
            vi.unstubAllGlobals();
            visual.stopSharing();
            setVoiceSessionSnapshot({ ...snapshot, status: 'disconnected', mode: 'idle', canStop: false });
        },
    };
}

describe('Voice streaming through retained initialization, execution transport and daemon RPC', () => {
    const bound = 'A coding Session is already bound.';
    const readTarget = async () => (await import('@/voice/runtime/voiceTargetStore')).useVoiceTargetStore.getState();

    it('answers a tool call by its id with a bound Session and a shared screen, and keeps queued context for the next words', async () => {
        const f = await createSharedPictureFixture('unsupported', true);
        try {
            await f.share();
            f.daemon.script.push(async () => {
                // Both happen while the model is deciding on the call.
                f.queueContext('QUEUED_BY_THE_PERSON');
                await f.stopSharing();
                return f.chooseTarget;
            });
            await f.say('Work with that Session.');

            expect(f.daemon.bodies).toHaveLength(2);
            const [asked, answered] = f.daemon.bodies;
            expect(JSON.stringify(asked)).toContain(bound);
            expect(JSON.stringify(asked)).toContain('A Computer display is shared');
            expect(answered!.input.slice(0, asked!.input.length)).toEqual(asked!.input);
            const continued = answered!.input.slice(asked!.input.length);
            expect(continued).toMatchObject([
                { type: 'function_call', call_id: 'call_target' },
                { type: 'function_call_output', call_id: 'call_target', output: expect.stringContaining('"ok":true') },
                { role: 'user', content: expect.stringContaining('Report the actual outcome') },
            ]);
            // The share ended in between, so the model hears that; what didn't change isn't repeated.
            const followUp = JSON.stringify(continued);
            expect(followUp).toContain('Nothing is shared with Voice now');
            expect(followUp).not.toContain(bound);
            expect(followUp).not.toContain('QUEUED_BY_THE_PERSON');
            expect(followUp).not.toContain('VOICE_TOOL_RESULTS_JSON:');

            await f.say('What did I queue?');
            const next = JSON.stringify(f.daemon.bodies[2]!.input.at(-1));
            expect(next).toContain('QUEUED_BY_THE_PERSON');
            expect(next).toContain('What did I queue?');
            await f.say('And now?');
            expect(JSON.stringify(f.daemon.bodies[3]!.input.at(-1))).not.toContain('QUEUED_BY_THE_PERSON');
        } finally {
            await f.close();
        }
    });

    it('tells the model with the result that a tool bound a Session', async () => {
        const f = await createSharedPictureFixture('unsupported', 'available');
        try {
            f.daemon.script.push(async () => f.chooseTarget);
            await f.say('Work with that Session.');
            const [asked, answered] = f.daemon.bodies;
            expect(JSON.stringify(asked)).not.toContain(bound);
            expect(answered!.input).toContainEqual(expect.objectContaining({ type: 'function_call_output', call_id: 'call_target' }));
            expect(answered!.input.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining(bound) });
            expect(JSON.stringify(answered!.input.at(-1))).not.toContain('Nothing is shared with Voice now');
        } finally {
            await f.close();
        }
    });

    it('speaks the invalid-request sentence after repeated malformed content for a known Session', async () => {
        const f = await createSessionSendTurnFixture(false, true);
        const invalid = (id: string, message: number) => ({ id, action: { t: 'sendSessionMessage',
            args: { sessionTitle: 'Willow', reply: 'none', message } } });
        const heard: string[] = [];
        f.daemon.script.push(async () => proposeActions([invalid('first', 17)]),
            async () => proposeActions([invalid('repair', 19)]),
            async () => proposeActions([invalid('later', 23)]));
        await f.run('Ask Willow to read the report.', {
            onAssistantTurn: ({ assistantText }) => { if (assistantText) heard.push(assistantText); },
        });
        expect(f.daemon.bodies.map(body => body.input.length)).toEqual([1, 4]);
        expect(f.received).toEqual([]);
        expect(heard).toEqual([invalidVoiceRequest]);
    });

    it('continues a repair that fixes one of two malformed recipients', async () => {
        const f = await createSessionSendTurnFixture(false, true);
        const send = (id: string, title: string, message: string | number) => ({ id, action: { t: 'sendSessionMessage',
            args: { sessionTitle: title, reply: 'none', message } } });
        const willow = send('willow', 'Willow', 'Read the report.');
        const birch = send('birch', 'Birch', 'Run checks.');
        f.daemon.script.push(
            async () => proposeActions([send('willow-first', 'Willow', 17), send('birch-first', 'Birch', 19)]),
            async () => proposeActions([willow, send('birch-repair', 'Birch', 23)]),
            async () => proposeActions([{ ...willow, id: 'willow-next' }, birch]),
        );
        await f.run('Ask Willow to read the report and Birch to run checks.');
        expect(f.daemon.bodies).toHaveLength(4);
        expect(f.received.map(({ sessionId, message }) => [sessionId, message])).toEqual([
            ['willow', 'Read the report.'], ['birch', 'Run checks.'],
        ]);
    });

    it('answers rejected Voice calls by id and runs Actions after the model resubmits them', async () => {
        const f = await createSharedPictureFixture('unsupported', 'available');
        const toolName = getVoiceActionFunctionTool().name;
        const calls = (...entries: ReadonlyArray<{ id: string; name: string; args: unknown }>) => new Response(
            `data: ${JSON.stringify({ type: 'response.completed', response: { output: entries.map(entry => ({
                type: 'function_call', call_id: entry.id, name: entry.name, arguments: JSON.stringify(entry.args),
            })) } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } },
        );
        const invalid = { t: 'sendSessionMessage', args: {} };
        const target = await readTarget();
        const targetBefore = target.primaryActionSessionAddress;
        let targetAfterRejection: typeof targetBefore | undefined;
        try {
            target.setPrimaryActionSessionAddress(null);
            f.daemon.script.push(
                async () => calls({ id: 'bad-input', name: toolName, args: invalid },
                    { id: f.chooseTarget.callId, name: toolName, args: f.chooseTarget.action }),
                async () => {
                    targetAfterRejection = (await readTarget()).primaryActionSessionAddress;
                    return calls({ id: 'bad-name', name: 'unavailableTool', args: f.chooseTarget.action });
                },
                async () => calls(
                    { id: 'corrected-target', name: toolName, args: f.chooseTarget.action },
                    { id: 'corrected', name: toolName, args: { t: 'listSessions', args: {} } },
                ),
            );
            await f.say('Work with that Session and check which Sessions are available.');

            const resultsIn = (index: number) => f.daemon.bodies[index]!.input
                .filter(item => item.type === 'function_call_output');
            expect(f.daemon.bodies).toHaveLength(4);
            expect(targetAfterRejection).toBeNull();
            expect(resultsIn(1)).toMatchObject([
                { call_id: 'bad-input', output: expect.stringContaining('invalid_parameters') },
                { call_id: f.chooseTarget.callId, output: expect.stringContaining('"ok":false') },
            ]);
            expect(JSON.parse(String(resultsIn(1)[0]!.output))).toMatchObject({
                details: { issues: expect.arrayContaining([expect.objectContaining({ path: ['message'] })]) },
            });
            expect(resultsIn(2)).toMatchObject([
                ...resultsIn(1),
                { call_id: 'bad-name', output: expect.stringContaining('unknown_action') },
            ]);
            expect(resultsIn(3)).toMatchObject([
                { call_id: 'corrected-target', output: expect.stringContaining('"ok":true') },
                { call_id: 'corrected', output: expect.stringContaining('"sessions"') },
            ]);
            expect((await readTarget()).primaryActionSessionAddress?.sessionId).toBe('streaming-target');
            expect(f.daemon.assistantHistory.map(entry => entry.text)).toContain('Answer from the provider.');
        } finally {
            target.setPrimaryActionSessionAddress(targetBefore);
            await f.close();
        }
    });

    it('keeps the finished Action after the answer to its tool call is cancelled, without a second effect', async () => {
        const f = await createSharedPictureFixture('unsupported', true);
        const turn = new AbortController();
        try {
            f.daemon.script.push(async () => f.chooseTarget, async signal => {
                f.queueContext('QUEUED_BEFORE_CANCEL');
                turn.abort();
                await new Promise<void>(resolve => {
                    if (signal?.aborted) resolve();
                    else signal?.addEventListener('abort', () => resolve(), { once: true });
                });
                signal?.throwIfAborted();
            });
            await f.say('Work with that Session.', turn.signal).catch(() => undefined);
            expect(f.daemon.bodies).toHaveLength(2);
            expect(f.daemon.bodies[1]!.input).toContainEqual(expect.objectContaining({ type: 'function_call_output', call_id: 'call_target' }));
            expect((await readTarget()).primaryActionSessionAddress?.sessionId).toBe('streaming-target');
            (await readTarget()).setPrimaryActionSessionAddress(null);

            await f.say('Something else.');
            const request = f.daemon.bodies[2]!;
            expect(JSON.stringify(request)).toContain('Something else.');
            expect(JSON.stringify(request)).toContain('QUEUED_BEFORE_CANCEL');
            // The finished Action stays known; it isn't asked for again.
            expect(request.input.filter(item => String(item.type).startsWith('function_call'))).toMatchObject([
                { type: 'function_call', call_id: 'call_target' }, { type: 'function_call_output', call_id: 'call_target' },
            ]);
            // A repeated call would have chosen the Session again.
            expect((await readTarget()).primaryActionSessionAddress).toBeNull();
        } finally {
            await f.close();
        }
    });

    it('gives the later Voice model the settled click when the person took the Computer back during native input', async () => {
        const { createComputerCaptureSource } = await import('../../../../../cli/src/daemon/computer/source');
        const { createComputerRoutes } = await import('../../../../../cli/src/daemon/computer/routes');
        const { createMachineLiveStreamCaptureRegistry } = await import('../../../../../cli/src/daemon/peer/mediation/stream/captureRegistry');
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { getRegisteredVoiceVisualFeature, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { runVoiceAgentTurnWithTools } = await import('@/voice/local/runVoiceAgentTurnWithTools');
        const { setActionApprovalOverride } = await import('@happier-dev/protocol/actions/actionSettings');

        const daemon = await createPictureTurnDaemon('unsupported');
        let handleComputerRequest: ((path: string, init?: RequestInit) => Promise<Response | null>) | undefined;
        const f = await createStreamingFixture({ daemon, async handleRequest(path, init) {
            return await handleComputerRequest?.(path, init) ?? null;
        } });
        f.storage.getState().applySettingsLocal({ actionsSettingsV1: setActionApprovalOverride({
            settings: f.storage.getState().settings.actionsSettingsV1, actionId: COMPUTER_INPUT_ACTION_ID, surface: 'voice', approvalRequired: false,
        }) });
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const { accountId } = lifetime.scope;
        const machineId = createSessionFixture().metadata?.machineId;
        if (!machineId) throw new Error('Expected the retained Voice Machine');
        const nativeStarted = createDeferred<void>();
        const takeoverReachedNative = createDeferred<void>();
        const nativeCanReturn = createDeferred<void>();
        let clicks = 0;
        const target = { kind: 'window', displayId: ':0', pid: 10, windowId: 20 } as const;
        const capture = { captureId: 'native-picture', png: Buffer.from([1, 2, 3]),
            geometry: { captureWidth: 40, captureHeight: 30, nativeWidth: 40, nativeHeight: 30,
                originX: 0, originY: 0, scaleX: 1, scaleY: 1, crop: { x: 0, y: 0, width: 40, height: 30 } },
            accessibility: { complete: true, nodes: [] } };
        let boundCaptureId: string | undefined;
        const computer = createComputerCaptureSource({
            sourceIdentity: { kind: 'machine-person', personId: accountId }, target, access: 'use',
            createDriver: async () => ({
                checkPermissions: async () => ({ capture: 'granted', input: 'granted' }),
                capture: async () => capture,
                async prepareCapture(target) {
                    return { capture, binding: { target, captureId: capture.captureId, geometry: capture.geometry, elementTokens: {} } };
                },
                bindCapture(binding) { boundCaptureId = binding.captureId; },
                async input(_target, captureId, operation, options) {
                    expect(captureId).toBe(boundCaptureId);
                    expect(operation).toEqual({ kind: 'click', x: 23, y: 16 });
                    clicks++;
                    options?.signal?.addEventListener('abort', () => takeoverReachedNative.resolve(undefined), { once: true });
                    nativeStarted.resolve(undefined);
                    await nativeCanReturn.promise;
                    return { status: 'dispatched' };
                },
                async listTargets() { return [{ target, title: 'Editor' }]; },
                probeWindow: async () => {},
                async captureFrame() { throw new Error('The test observes a still picture'); },
                close: async () => {},
            }),
        });
        computer.grantConsent();
        const registry = createMachineLiveStreamCaptureRegistry();
        registry.register({ sourceId: computer.sourceId, streamFamily: 'screen', computer, adapter: computer.adapter,
            capabilities: { v: 1, sourceId: computer.sourceId, sourceKind: 'screen', supportedCodecs: ['image.frame.v1'],
                inputMode: 'shared', sidebands: [], health: { status: 'available' } } });
        const routes = createComputerRoutes({ machineId, registry, executablePath: '/managed/provider',
            resolveProviderSettings: () => ({ defaultProvider: 'cua', enabledProviders: ['cua'] }) });
        const machineAdmission = { actorAccountId: accountId, custodianAccountId: accountId, role: 'manage' as const,
            machineId, installationId: 'test-installation', encryptionMode: 'plain' as const };
        const stopped = new AbortController();
        const snapshot = { adapterId: 'local_conversation', sessionId: f.controlSessionId, status: 'connected', mode: 'listening', canStop: true } as const;
        setVoiceSessionSnapshot(snapshot, f.binding, { accountScope: lifetime.scope, conversationScope: null });
        const feature = await getRegisteredVoiceVisualFeature();
        if (!feature?.available) throw new Error('Expected the installed visual feature');

        let firstTurn: ReturnType<typeof runVoiceAgentTurnWithTools> | undefined;
        let takeover: ReturnType<typeof routes.dispatch> | undefined;
        try {
            const account = await captureLazyActionAccountContext(lifetime.scope.serverId);
            const machineResults: Array<ReturnType<typeof ComputerActionResultV1Schema.parse>> = [];
            try {
                const serverUrl = account.endpointUrl;
                if (!account.serverIdentityId) throw new Error('Expected the Computer Action Home');
                const home = { serverUrl, serverIdentityId: account.serverIdentityId, accountId, machineId, tokenEpoch: 0,
                    requesterInvocation: 'optional' as const };
                const selectedTarget = await createExternalActionAccountHttpBoundary({ ...home, actionId: 'computer.target.get',
                    execute: input => routes.dispatch('computer.target.get', input,
                        { surface: 'ui', authority: 'account_automation', machineAdmission }),
                });
                const computerInput = await createExternalActionAccountHttpBoundary({ ...home, actionId: COMPUTER_INPUT_ACTION_ID,
                    async execute(input) {
                        const result = ComputerActionResultV1Schema.parse(await routes.dispatch(COMPUTER_INPUT_ACTION_ID, input,
                            { surface: 'voice', authority: 'account_automation', machineAdmission }));
                        machineResults.push(result);
                        return result;
                    },
                });
                handleComputerRequest = async (path, init) => {
                    const url = new URL(path, serverUrl);
                    return await computerInput.handle(url, init) ?? await selectedTarget.handle(url, init);
                };
            } finally { account.dispose(); }
            const share = await feature.reviewComputerShare({ access: 'use', processingDestination: 'Voice',
                source: { machineId, target, provider: 'cua' } },
            { sourceId: computer.sourceId, signal: new AbortController().signal, accountLifetime: lifetime }).share();
            expect(share).toHaveProperty('marks');
            const { captureId } = await computer.observe();
            daemon.script.push(async () => ({
                callId: 'click-before-stop',
                action: { t: 'action_execute', args: { actionId: COMPUTER_INPUT_ACTION_ID,
                    input: { captureId, operation: { kind: 'click', x: 23, y: 16 } } } },
            }));

            let appResult: unknown;
            firstTurn = runVoiceAgentTurnWithTools({
                sessionId: f.controlSessionId, voiceAgentSessions: f.transport, signal: stopped.signal,
                userText: 'Click Save.', durableLocalId: 'click-before-stop',
                async onToolResults({ toolResults }) {
                    appResult = toolResults[0]?.result;
                    stopped.abort();
                },
            });
            const endedBeforeNative = () => {
                throw new Error(`The first Voice reply ended before native input: ${JSON.stringify(appResult)}`);
            };
            await Promise.race([nativeStarted.promise, firstTurn.then(endedBeforeNative, endedBeforeNative)]);
            takeover = routes.dispatch('computer.control.interrupt', { machineId, sourceId: computer.sourceId, provider: 'cua', target },
                { surface: 'ui', authority: 'present_user', machineAdmission });
            await takeoverReachedNative.promise;
            nativeCanReturn.resolve(undefined);
            await expect(takeover).resolves.toMatchObject({ status: 'interrupted' });
            await expect(firstTurn).rejects.toMatchObject({ name: 'AbortError' });
            expect(machineResults).toEqual([expect.objectContaining({ status: 'interrupted', completion: 'known', inputResult: { status: 'dispatched' } })]);
            expect(machineResults[0]).not.toHaveProperty('code');
            expect(appResult).toMatchObject({ ok: false, errorCode: 'human_interrupted', details: { inputResult: { status: 'dispatched' } } });
            expect(computer.status().controller).toBe('human');
            expect(clicks).toBe(1);
            expect(daemon.bodies).toHaveLength(1);

            await runVoiceAgentTurnWithTools({ sessionId: f.controlSessionId, voiceAgentSessions: f.transport,
                userText: 'What did the click do?', durableLocalId: 'ask-after-stop' });
            expect(daemon.bodies).toHaveLength(2);
            const outputs = daemon.bodies[1]!.input.filter(item => item.type === 'function_call_output' && item.call_id === 'click-before-stop');
            expect(outputs).toHaveLength(1);
            expect(JSON.parse(String(outputs[0]?.output))).toMatchObject({ details: { inputResult: { status: 'dispatched' } } });
            expect(clicks).toBe(1);
        } finally {
            stopped.abort();
            nativeCanReturn.resolve(undefined);
            await Promise.allSettled([firstTurn, takeover]);
            feature.stopSharing();
            setVoiceSessionSnapshot({ ...snapshot, status: 'disconnected', mode: 'idle', canStop: false });
            await routes.dispose();
        }
    });

    it('still gives a new Run the outcome when the Run that asked for the tool is gone', async () => {
        const f = await createSharedPictureFixture('unsupported', true, false);
        try {
            await f.share();
            f.daemon.script.push(async () => f.chooseTarget);
            f.daemon.loseRunBeforeNextTurn();
            await f.say('Work with that Session.');

            expect(f.daemon.bodies).toHaveLength(2);
            const request = JSON.stringify(f.daemon.bodies[1]);
            expect(request).toContain('setPrimaryActionSession');
            expect(request).toContain('Report the actual outcome');
            expect(request).toContain(bound);
            expect(request).toContain('A Computer display is shared');
        } finally {
            await f.close();
        }
    });

    it('gives the original Brief receipt to the next model input without a generation for the delegated reply', async () => {
        const daemon = await createPictureTurnDaemon('unsupported');
        const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const f = await createStreamingFixture({ daemon, async handleRequest(path, init) {
            return path === '/v1/artifacts' || path.startsWith('/v1/artifacts/') ? await artifacts.handle(path, init) : null;
        } });
        const { useVoiceBriefHomeRequest } = await import('@/components/voice/brief/useVoiceBriefHomeRequest');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const scope = captureActiveServerAccountScopeLifetime()!.scope;
        const snapshot = { adapterId: 'local_conversation', sessionId: f.controlSessionId, status: 'connected', mode: 'listening', canStop: true } as const;
        setVoiceSessionSnapshot(snapshot, f.binding, { accountScope: scope, conversationScope: null });
        const open = vi.fn();
        function BriefHome() { useVoiceBriefHomeRequest({ available: true, onOpen: open }); return null; }
        const credentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl);
        if (!credentials) throw new Error('Missing restored Account credentials');
        const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials, children: React.createElement(BriefHome) }));
        const { runVoiceAgentTurnWithTools } = await import('@/voice/local/runVoiceAgentTurnWithTools');
        const ask = (userText: string) => runVoiceAgentTurnWithTools({ sessionId: f.controlSessionId,
            userText, durableLocalId: userText, voiceAgentSessions: f.transport,
            playHostText: async () => ({ status: 'completed' }) });
        try {
            daemon.script.push(async () => ({ callId: 'actual-brief', action: { t: 'requestVoiceBrief', args: {} } }));
            const brief = await ask('Brief me.');
            expect(open, JSON.stringify(brief.toolResultBatches)).toHaveBeenCalledOnce();
            expect(daemon.bodies).toHaveLength(1);
            expect(brief.toolResultBatches[0]).toMatchObject([{ t: 'requestVoiceBrief' }]);

            await ask('What did you set up?');
            const input = daemon.bodies[1]!.input;
            const receipt = input.filter(item => item.type === 'function_call_output');
            expect(receipt).toMatchObject([{ call_id: 'actual-brief', output: expect.stringContaining('waiting') }]);
            expect(input.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('What did you set up?') });
            await ask('And now?');
            expect(daemon.bodies[2]!.input.filter(item => item.type === 'function_call_output')).toEqual(receipt);
            expect(open).toHaveBeenCalledOnce();
        } finally {
            await screen.unmount();
            setVoiceSessionSnapshot({ ...snapshot, status: 'disconnected', mode: 'idle', canStop: false });
        }
    });

    async function createSessionSendTurnFixture(loseReceipt: boolean, namedRecipients = false) {
        const daemon = await createPictureTurnDaemon('unsupported');
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { SESSION_MESSAGE_SEND_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { getActionSpec, SessionSendMessageInputSchema } = await import('@happier-dev/protocol/actions/actionSpecs');
        const { actionSpecToActionDefinitionV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
        const { SessionMessageSendResultV1Schema } = await import('@happier-dev/protocol/sessions/messages/sessionInputAdmission');
        const pending = createSessionPendingHttpBoundary('streaming-target');
        const pendingBySession = new Map([
            ['streaming-target', pending],
            ...(namedRecipients ? ['willow', 'birch'].map(id => [id, createSessionPendingHttpBoundary(id)] as const) : []),
        ]);
        const received: Array<{ sessionId: string; localId: string; message: string }> = [];
        let handleAction: ((path: string, init?: RequestInit) => Promise<Response | null>) | undefined;
        const f = await createStreamingFixture({ daemon, target: true, namedRecipients, async handleRequest(path, init) {
            return await handleAction?.(path, init) ?? null;
        } });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const account = await captureLazyActionAccountContext(f.binding.targetSessionAddress!.serverId);
        const { endpointUrl: serverUrl, serverIdentityId, accountId } = account;
        account.dispose();
        if (!serverIdentityId) throw new Error('Missing Voice Action Home identity');
        const home = { serverUrl, serverIdentityId, accountId, machineId: 'machine-1', tokenEpoch: 0 };
        const spec = await createExternalActionAccountHttpBoundary({ ...home, actionId: 'action.spec.get',
            execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec(SESSION_MESSAGE_SEND_ACTION_ID_V1), {
                surface: 'ui', includeOutputSchema: false,
            }) }),
        });
        const action = await createExternalActionAccountHttpBoundary({ ...home, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1,
            async execute(input, { requestId }) {
                const send = SessionSendMessageInputSchema.parse(input);
                if (typeof send.sessionId !== 'string') throw new Error('Expected a plain fixture Session id');
                const targetPending = pendingBySession.get(send.sessionId);
                if (!targetPending || !('message' in send)) throw new Error('Expected the authored input for a fixture Session');
                const localId = send.localId ?? `action-request:${requestId}`;
                received.push({ sessionId: send.sessionId, localId, message: send.message });
                const response = targetPending.handle(new URL(`/v2/sessions/${send.sessionId}/pending`, serverUrl), {
                    method: 'POST', body: JSON.stringify({ localId, requestedAction: send.requestedAction ?? { v: 1, kind: 'steer_if_active' },
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: send.message }, meta: send.messageMeta } },
                    }),
                });
                if (!response?.ok) throw new Error('Expected the Home Pending response');
                const receipt: { pending?: { localId?: string } } = loseReceipt ? {} : await response.json();
                return SessionMessageSendResultV1Schema.parse(receipt.pending?.localId === localId
                    ? { status: 'accepted', localId }
                    : { status: 'outcomeUnknown', localId, code: 'session_input_pending' });
            },
        });
        handleAction = async (path, init) => {
            const url = new URL(path, serverUrl);
            return await spec.handle(url, init) ?? await action.handle(url, init);
        };
        const { runVoiceAgentTurnWithTools } = await import('@/voice/local/runVoiceAgentTurnWithTools');
        const run = (userText: string, options: Partial<Parameters<typeof runVoiceAgentTurnWithTools>[0]> = {}) =>
            runVoiceAgentTurnWithTools({ sessionId: f.controlSessionId, userText, durableLocalId: userText,
                voiceAgentSessions: f.transport, currentToolSessionAddress: f.binding.targetSessionAddress,
                currentToolSessionId: f.binding.targetSessionAddress?.sessionId, ...options });
        return { daemon, run, received, pending, pendingBySession, address: f.binding.targetSessionAddress! };
    }

    const sendCall = (id: string, message: string) => ({ id, action: { t: 'sendSessionMessage', args: {
        sessionTitle: null, reply: 'none', message,
    } } });
    const providerSse = (...events: ReadonlyArray<Record<string, unknown>>) => new Response(events.map(event =>
        `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
    const proposeActions = (actions: readonly { id: string; action: unknown }[], speech?: string) => providerSse(
        ...(speech ? [{ type: 'response.output_text.delta', delta: speech }] : []),
        { type: 'response.completed', response: { output: actions.map(({ id, action }) => ({
            type: 'function_call', call_id: id, name: getVoiceActionFunctionTool().name, arguments: JSON.stringify(action),
        })) } },
    );

    describe.each(['Local', 'Hosted'] as const)('%s Session send repair', transport => {
        it.each([
            { label: 'named to open', first: { sessionTitle: 'Willow' }, repair: { sessionTitle: null }, failure: 'invalid' },
            { label: 'named to another name', first: { sessionTitle: 'Willow' }, repair: { sessionTitle: 'Birch' }, failure: 'invalid' },
            { label: 'missing to open', first: {}, repair: { sessionTitle: null }, failure: 'invalid' },
            { label: 'unknown name to open', first: { sessionTitle: 'Maple' }, repair: { sessionTitle: null }, failure: 'session_not_found' },
            { label: 'same named Session', first: { sessionTitle: 'Willow' }, repair: { sessionTitle: 'Willow' }, failure: 'invalid', deliveredTo: 'willow' },
            { label: 'explicit open Session', first: { sessionTitle: null }, repair: { sessionTitle: null }, failure: 'invalid', deliveredTo: 'streaming-target' },
        ])('preserves the intended recipient for $label', async ({ first, repair, failure, deliveredTo }) => {
            const f = await createSessionSendTurnFixture(false, true);
            const firstCall = { id: 'first', action: { t: 'sendSessionMessage',
                args: { ...first, reply: 'none', message: failure === 'invalid' ? 5 : 'Check the build.' } } };
            const repairedCall = { id: 'repair', action: { t: 'sendSessionMessage',
                args: { ...repair, reply: 'none', message: 'Check the build.' } } };
            const freshCalls = [sendCall('open', 'Run the checks.'), {
                id: 'named', action: { t: 'sendSessionMessage',
                    args: { sessionTitle: 'Willow', reply: 'none', message: 'Read the report.' } },
            }];
            const repairFailure = failure === 'invalid' ? 'invalid_parameters' : 'voice_tool_requires_user_input';
            const guidance = failure === 'invalid' && !deliveredTo ? {
                issues: [expect.objectContaining({ path: ['sessionTitle'], message: 'sessionTitle' in first
                    ? 'Keep the recipient of the refused call. To message another Session, ask the person first.'
                    : "The refused call didn't say which Session. Use the name the person said; if they meant the open Session or you aren't sure, ask them.",
                })],
            } : undefined;
            const checkRepairDelivery = () => {
                expect(f.received).toMatchObject(deliveredTo ? [
                    { sessionId: deliveredTo, message: 'Check the build.' },
                ] : []);
            };
            if (transport === 'Local') {
                f.daemon.script.push(async () => proposeActions([firstCall]), async () => proposeActions([repairedCall]));
                const result = await f.run('Check the build.');
                const outputs = f.daemon.bodies.flatMap(body => body.input.filter(item => item.type === 'function_call_output'));
                const toolResult = (id: string) => JSON.parse(String(outputs.find(item => item.call_id === id)?.output));
                const code = (id: string) => toolResult(id).errorCode;
                expect(code('first')).toBe(failure === 'invalid' ? 'invalid_parameters' : failure);
                checkRepairDelivery();
                if (deliveredTo) {
                    expect(result.toolResultBatches[0]?.[0]?.result).toMatchObject({
                        ok: true, status: 'accepted', localId: f.received[0]!.localId,
                    });
                } else if ('sessionTitle' in first) {
                    expect(code('repair')).toBe(repairFailure);
                    if (guidance) expect(toolResult('repair').details).toMatchObject(guidance);
                } else {
                    expect(f.daemon.bodies).toHaveLength(2);
                    expect(result.assistantTurns).toEqual([expect.stringMatching(/session/i)]);
                }

                f.daemon.script.push(async () => proposeActions(freshCalls));
                const fresh = await f.run('Run the checks here and ask Willow to read the report.');
                expect(fresh.toolResultBatches[0]?.map(entry => entry.result)).toMatchObject([
                    ...f.received.slice(-2).map(({ localId }) => ({ ok: true, status: 'accepted', localId })),
                ]);
            } else {
                const { createDefaultRealtimeToolBarrier } = await import('@/voice/tools/defaultRealtimeToolBarrier');
                const { createVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
                const decisionLedger = createVoiceSpokenDecisionLedger();
                const barrier = createDefaultRealtimeToolBarrier({
                    decisionLedger, resolveSessionId: () => f.address.sessionId,
                    resolveCurrentSessionAddress: async () => f.address, currentServerId: f.address.serverId,
                    submitResults: async () => {}, continueResponse: async () => {},
                });
                onTestFinished(barrier.dispose);
                const run = (responseId: string, personTurnSeq: number, calls: readonly { id: string; action: VoiceAssistantAction }[]) =>
                    barrier.run({ responseId, personTurnSeq, turnOrigin: 'person', calls: calls.map(({ id, action }, order) => ({
                        v: 1, responseId, callId: id, order, toolName: action.t, arguments: JSON.stringify(action.args),
                    })) });
                const turn = decisionLedger.beginPersonTurn();
                const firstResult = await run('first-response', turn, [firstCall]);
                expect(firstResult.results).toMatchObject([{ status: 'error', errorCode: failure === 'invalid' ? 'invalid_tool_call' : failure }]);
                const repairResult = await run('repair-response', turn, [repairedCall]);
                checkRepairDelivery();
                expect(repairResult.results).toMatchObject([deliveredTo
                    ? { status: 'success', output: { status: 'accepted', localId: f.received[0]!.localId } }
                    : { status: 'error', errorCode: failure === 'invalid' ? 'invalid_tool_call' : repairFailure },
                ]);
                if (guidance) expect(repairResult.results[0]).toMatchObject({ errorDetails: guidance });
                const fresh = await run('next-response', decisionLedger.beginPersonTurn(), freshCalls);
                expect(fresh.results).toMatchObject([
                    ...f.received.slice(-2).map(({ localId }) => ({ status: 'success', output: { status: 'accepted', localId } })),
                ]);
            }
            expect(f.received.slice(deliveredTo ? 1 : 0).map(({ sessionId, message }) => [sessionId, message])).toEqual([
                ['streaming-target', 'Run the checks.'], ['willow', 'Read the report.'],
            ]);
            for (const { sessionId, localId } of f.received) {
                expect(f.pendingBySession.get(sessionId)?.enqueued.has(localId)).toBe(true);
            }
            expect(f.pendingBySession.get('birch')?.enqueued.size).toBe(0);
        });
    });

    describe.each(['Willow first', 'Cedar first'] as const)('two Session sends with %s', order => {
        const willowFirst = order === 'Willow first';
        const willow = { id: 'willow-first', action: { t: 'sendSessionMessage',
            args: { sessionTitle: 'Willow', reply: 'none', message: 5 } } };
        const cedar = sendCall('cedar-first', 'Run the checks.');
        const repair = { id: 'willow-repair', action: { t: 'sendSessionMessage',
            args: { ...willow.action.args, message: 'Read the report.' } } };
        const first = willowFirst ? [willow, cedar] : [cedar, willow];

        it('locally rejects changed open text before repairing both sends', async () => {
            const f = await createSessionSendTurnFixture(false, true);
            const cedarOnly = sendCall('cedar-only', 'Send the report.');
            const cedarRetry = sendCall('cedar-retry', 'Run the checks.');
            const repaired = willowFirst ? [repair, cedarRetry] : [cedarRetry, repair];
            f.daemon.script.push(async () => proposeActions(first), async () => proposeActions([cedarOnly]),
                async () => proposeActions(repaired));
            const result = await f.run('Tell Willow to read the report and Cedar to run the checks.');
            expect(f.received.map(({ sessionId, message }) => [sessionId, message])).toEqual(willowFirst
                ? [['willow', 'Read the report.'], ['streaming-target', 'Run the checks.']]
                : [['streaming-target', 'Run the checks.'], ['willow', 'Read the report.']]);
            expect(result.toolResultBatches[0]?.map(({ result }) => result)).toMatchObject(
                f.received.map(({ localId }) => ({ ok: true, status: 'accepted', localId })),
            );
            for (const { sessionId, localId } of f.received) {
                expect(f.pendingBySession.get(sessionId)?.enqueued.has(localId)).toBe(true);
            }
            const outputs = f.daemon.bodies.flatMap(body => body.input.filter(item => item.type === 'function_call_output'));
            expect(JSON.parse(String(outputs.find(item => item.call_id === cedarOnly.id)?.output))).toMatchObject({
                errorCode: 'invalid_parameters',
            });
        });

        it('on Hosted admits the other send when the refused recipient is repaired', async () => {
            const f = await createSessionSendTurnFixture(false, true);
            const { createDefaultRealtimeToolBarrier } = await import('@/voice/tools/defaultRealtimeToolBarrier');
            const { createVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
            const decisionLedger = createVoiceSpokenDecisionLedger();
            const barrier = createDefaultRealtimeToolBarrier({
                decisionLedger, resolveSessionId: () => f.address.sessionId,
                resolveCurrentSessionAddress: async () => f.address, currentServerId: f.address.serverId,
                submitResults: async () => {}, continueResponse: async () => {},
            });
            onTestFinished(barrier.dispose);
            const personTurnSeq = decisionLedger.beginPersonTurn();
            const run = (responseId: string, calls: readonly { id: string; action: VoiceAssistantAction }[]) =>
                barrier.run({ responseId, personTurnSeq, turnOrigin: 'person', calls: calls.map(({ id, action }, order) => ({
                    v: 1, responseId, callId: id, order, toolName: action.t, arguments: JSON.stringify(action.args),
                })) });
            const initial = await run('first-response', first);
            // The barrier validates every sibling before admitting any effect.
            expect(initial.results).toMatchObject(first.map(({ id }) => id === willow.id
                ? { status: 'error', errorCode: 'invalid_tool_call' }
                : { status: 'cancelled', errorCode: 'tool_cancelled' }));
            expect(f.received).toEqual([]);
            const cedarRetry = sendCall('cedar-retry', 'Run the checks.');
            const repaired = await run('repair-response', willowFirst ? [repair, cedarRetry] : [cedarRetry, repair]);
            expect(f.received.map(({ sessionId, message }) => [sessionId, message])).toEqual(willowFirst
                ? [['willow', 'Read the report.'], ['streaming-target', 'Run the checks.']]
                : [['streaming-target', 'Run the checks.'], ['willow', 'Read the report.']]);
            expect(repaired.results).toMatchObject(f.received
                .map(({ localId }) => ({ status: 'success', output: { status: 'accepted', localId } })));
            for (const { sessionId, localId } of f.received) {
                expect(f.pendingBySession.get(sessionId)?.enqueued.has(localId)).toBe(true);
            }
        });
    });

    async function createHostedSendRepair(f: Awaited<ReturnType<typeof createSessionSendTurnFixture>>, heard: string[]) {
        const { createDefaultRealtimeToolBarrier } = await import('@/voice/tools/defaultRealtimeToolBarrier');
        const { createVoiceSpokenDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
        const decisionLedger = createVoiceSpokenDecisionLedger();
        const continuations = vi.fn(async (_text?: string, _continueAfterReadout?: boolean) => {});
        const barrier = createDefaultRealtimeToolBarrier({
            decisionLedger, resolveSessionId: () => f.address.sessionId,
            resolveCurrentSessionAddress: async () => f.address, currentServerId: f.address.serverId,
            submitResults: async () => {},
            continueResponse: async (_id, _signal, _origin, _seq, text, continueAfterReadout) => {
                if (text) heard.push(text);
                await continuations(text, continueAfterReadout);
            },
        });
        onTestFinished(barrier.dispose);
        const run = (responseId: string, personTurnSeq: number, calls: readonly { id: string; action: VoiceAssistantAction }[]) =>
            barrier.run({ responseId, personTurnSeq, turnOrigin: 'person', calls: calls.map(({ id, action }, order) => ({
                v: 1, responseId, callId: id, order, toolName: action.t, arguments: JSON.stringify(action.args),
            })) });
        return { run, decisionLedger, continuations };
    }

    const invalidVoiceRequest = "I couldn't run that action because its request was invalid. Please try again.";
    const repairSend = (id: string, sessionTitle: string | null, message: string | number) =>
        ({ id, action: { t: 'sendSessionMessage', args: { sessionTitle, reply: 'none', message } } });

    describe.each(['Local', 'Hosted'] as const)('%s custody and repair progress', transport => {
        async function runWaves(
            f: Awaited<ReturnType<typeof createSessionSendTurnFixture>>,
            waves: readonly (readonly { id: string; action: VoiceAssistantAction }[])[],
        ) {
            const heard: string[] = [];
            if (transport === 'Local') {
                f.daemon.script.push(...waves.map(wave => async () => proposeActions(wave)));
                await f.run('Ask Willow to read the report and Birch to run checks.', {
                    onAssistantTurn: ({ assistantText }) => { if (assistantText && assistantText !== 'Answer from the provider.') heard.push(assistantText); },
                });
            } else {
                const { run, decisionLedger, continuations } = await createHostedSendRepair(f, []);
                const turn = decisionLedger.beginPersonTurn();
                for (const [index, wave] of waves.entries()) {
                    await run(`wave-${index}`, turn, wave);
                    const [hostText, continueAfterReadout] = continuations.mock.calls.at(-1) ?? [];
                    if (hostText && !continueAfterReadout) {
                        heard.push(hostText);
                        break;
                    }
                }
            }
            return heard;
        }

        const badWillow = repairSend('bad-willow', 'Willow', 17);
        const badBirch = repairSend('bad-birch', 'Birch', 19);
        const willow = repairSend('willow', 'Willow', 'Read the report.');
        const birch = repairSend('birch', 'Birch', 'Run checks.');
        const diverted = repairSend('diverted', null, 'Run checks.');
        const notes = repairSend('notes', null, 'Check notes.');
        const deliveries = (f: Awaited<ReturnType<typeof createSessionSendTurnFixture>>) =>
            f.received.map(({ sessionId, message }) => [sessionId, message]);

        it.each([
            { name: 'beside a corrected send', initial: [badWillow, birch], repairs: [[willow, diverted]], sent: [] },
            { name: 'after a corrected send has run', initial: [badWillow, birch], repairs: [[willow], [diverted]], sent: [['willow', 'Read the report.']] },
            { name: 'by substituting the words of a held open send', initial: [badWillow, badBirch, notes], repairs: [[willow, diverted]], sent: [] },
        ])('keeps the open Session empty $name', async ({ initial, repairs, sent }) => {
            const f = await createSessionSendTurnFixture(false, true);
            await runWaves(f, [initial, ...repairs]);
            expect(deliveries(f)).toEqual(sent);
            expect(f.pending.enqueued.size).toBe(0);
        });

        it.each([
            { name: 'after Willow has been sent', waves: [[badWillow], [willow], [badBirch], [birch]] },
            { name: 'in the batch correcting Willow', waves: [[badWillow], [willow, badBirch], [willow, birch]] },
        ])('gives Birch its first retry $name', async ({ waves }) => {
            const f = await createSessionSendTurnFixture(false, true);
            const heard = await runWaves(f, waves);
            expect(deliveries(f)).toEqual([['willow', 'Read the report.'], ['birch', 'Run checks.']]);
            expect(heard).toEqual(transport === 'Local' ? [expect.stringMatching(/^Queued for Willow\.? Queued for Birch$/u)] : []);
        });

        it('keeps swapped repair texts out of all Sessions and only gives the model one more silent round', async () => {
            const f = await createSessionSendTurnFixture(false, true);
            const first = [
                repairSend('first-willow', 'Willow', 'Inspect logs'),
                repairSend('first-birch', 'Birch', 'Run tests'),
                repairSend('bad-cedar', 'Cedar', 17),
            ];
            const swapped = [
                repairSend('swap-willow', 'Willow', 'Run tests'),
                repairSend('swap-birch', 'Birch', 'Inspect logs'),
                repairSend('repair-cedar', 'Cedar', 'Check notes'),
            ];
            const secondSwap = swapped.map(call => ({ ...call, id: call.id + '-again' }));
            const repaired = [
                repairSend('cedar', 'Cedar', 'Check notes'),
                repairSend('birch', 'Birch', 'Run tests'),
                repairSend('willow', 'Willow', 'Inspect logs'),
            ];
            const heard: string[] = [];
            const checkSilentRefusal = (feedback: unknown) => {
                expect(deliveries(f)).toEqual([]);
                expect(heard).toEqual([]);
                const serialized = JSON.stringify(feedback);
                expect(serialized).toContain('Willow');
                expect(serialized).toContain('Birch');
                expect(serialized).not.toMatch(/Inspect logs|Run tests/u);
            };

            if (transport === 'Local') {
                const run = (words: string) => f.run(words, {
                    onAssistantTurn: ({ assistantText }) => {
                        if (assistantText && assistantText !== 'Answer from the provider.') heard.push(assistantText);
                    },
                });
                const intermediate: Array<{ delivered: string[][]; spoken: string[]; feedback: unknown }> = [];
                const nextWave = (calls: typeof swapped) => async () => {
                    const outputs = f.daemon.bodies.at(-1)?.input.filter(item => item.type === 'function_call_output');
                    intermediate.push({ delivered: deliveries(f), spoken: [...heard], feedback: outputs });
                    return proposeActions(calls);
                };
                const checkIntermediate = () => {
                    const snapshot = intermediate.at(-1);
                    expect(snapshot).toMatchObject({ delivered: [], spoken: [] });
                    const serialized = JSON.stringify(snapshot?.feedback);
                    expect(serialized).toContain('Willow');
                    expect(serialized).toContain('Birch');
                    expect(serialized).not.toMatch(/Inspect logs|Run tests/u);
                };
                f.daemon.script.push(async () => proposeActions(first), async () => proposeActions(swapped), nextWave(secondSwap));
                await run('Ask Willow to inspect logs, Birch to run tests, and Cedar to check notes.');
                expect(deliveries(f)).toEqual([]);
                expect(f.daemon.bodies).toHaveLength(3);
                checkIntermediate();
                expect(heard).toEqual([invalidVoiceRequest]);

                heard.length = 0;
                f.daemon.script.push(async () => proposeActions(first), async () => proposeActions(swapped), nextWave(repaired));
                await run('Try those three messages again.');
                checkIntermediate();
            } else {
                const { run, decisionLedger, continuations } = await createHostedSendRepair(f, heard);
                const turn = decisionLedger.beginPersonTurn();
                await run('initial', turn, first);
                expect(deliveries(f)).toEqual([]);
                checkSilentRefusal((await run('swapped', turn, swapped)).results[0]?.errorDetails);
                expect(continuations.mock.calls).toEqual([[undefined, undefined], [undefined, undefined]]);
                await run('swapped-again', turn, secondSwap);
                expect(deliveries(f)).toEqual([]);
                expect(continuations.mock.calls).toHaveLength(3);
                expect(heard).toEqual([invalidVoiceRequest]);

                heard.length = 0;
                const newTurn = decisionLedger.beginPersonTurn();
                await run('new-initial', newTurn, first);
                checkSilentRefusal((await run('new-swapped', newTurn, swapped)).results[0]?.errorDetails);
                await run('repaired', newTurn, repaired);
            }
            expect(deliveries(f)).toEqual([
                ['streaming-target', 'Check notes'], ['birch', 'Run tests'], ['willow', 'Inspect logs'],
            ]);
            expect([...f.pendingBySession.values()].map(({ enqueued }) => enqueued.size)).toEqual([1, 1, 1]);
        });

        it('stops stalled content with the invalid-request sentence for a known Session', async () => {
            const f = await createSessionSendTurnFixture(false, true);
            const heard = await runWaves(f, [[badWillow], [repairSend('still-bad', 'Willow', 23)], [willow]]);
            expect(deliveries(f)).toEqual([]);
            expect(heard).toEqual([invalidVoiceRequest]);
        });
    });

    it.each([
        { name: 'a path', message: 'Look at docs/testing.md.' },
        { name: 'a line break', message: 'Run the tests.\nThen stop.' },
    ])('gives Hosted Voice content-free repair instructions for a message with $name', async ({ message }) => {
        const f = await createSessionSendTurnFixture(false, true);
        const { run, decisionLedger, continuations } = await createHostedSendRepair(f, []);
        const turn = decisionLedger.beginPersonTurn();
        await run('initial', turn, [repairSend('willow', 'Willow', message), repairSend('bad-cedar', 'Cedar', 17)]);
        const retry = await run('reworded', turn, [repairSend('reworded-willow', 'Willow', 'Please do this instead.')]);
        expect(f.received).toEqual([]);
        expect(continuations.mock.calls).toEqual([[undefined, undefined], [undefined, undefined]]);
        expect(JSON.stringify(retry.results)).not.toMatch(/Look at|docs\/testing|path_redacted|Run the tests|Then stop/u);
        expect(retry.results[0]?.errorDetails).toMatchObject({ issues: [
            expect.objectContaining({ message: expect.stringContaining('For {"sessionTitle":"Willow"}, repeat the first valid message and heldItem you gave for it unchanged') }),
            expect.anything(),
        ] });

        const admitted = await run('unchanged', turn, [repairSend('unchanged-willow', 'Willow', message)]);
        expect(admitted.results).toMatchObject([{ status: 'success' }]);
        expect(f.received).toMatchObject([{ sessionId: 'willow', message }]);
        expect([...f.pendingBySession.get('willow')!.enqueued.values()]).toMatchObject([
            { content: { t: 'plain', v: { content: { text: message } } } },
        ]);
    });

    it.each(['named tool', 'wrapped Action'] as const)(
        'lets Hosted Voice speak a successful read alongside an execution-time recipient refusal from the %s',
        async transport => {
            const f = await createSessionSendTurnFixture(false, true);
            const { run, decisionLedger, continuations } = await createHostedSendRepair(f, []);
            const { SESSION_MESSAGE_SEND_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
            const { VOICE_ACTION_EXECUTE_TOOL_NAME } = await import('@happier-dev/protocol/voice/actions');
            const input = { sessionTitle: null, serverId: f.address.serverId, reply: 'none', message: 'Run checks.' };
            const refusal = { id: 'refused-at-execution', action: transport === 'named tool'
                ? { t: 'sendSessionMessage', args: input }
                : { t: VOICE_ACTION_EXECUTE_TOOL_NAME, args: { actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input } } };
            const { voiceSendAskWhichSession } = await import('@happier-dev/protocol/actions/executor/sessionScope');
            const result = await run('read-and-refusal', decisionLedger.beginPersonTurn(), [
                { id: 'answered-read', action: { t: 'listSessions', args: {} } }, refusal,
            ]);
            expect(result.results).toMatchObject([
                { callId: 'answered-read', status: 'success' },
                { callId: refusal.id, errorCode: 'invalid_parameters', errorDetails: { nextStep: voiceSendAskWhichSession } },
            ]);
            expect(continuations).toHaveBeenCalledOnce();
            expect(continuations).toHaveBeenCalledWith(undefined, undefined);
            expect(f.received).toEqual([]);
        },
    );

    it.each(['Local', 'Hosted'] as const)('%s silently returns a named send repair to the model once', async transport => {
        const f = await createSessionSendTurnFixture(false, true);
        const heard: string[] = [];
        const send = (id: string, args: Record<string, unknown>, message: string | number) =>
            ({ id, action: { t: 'sendSessionMessage', args: { ...args, reply: 'none', message } } });
        const named = { sessionTitle: 'Willow' };
        const first = send('first', named, 17);
        const wrong = send('wrong', {}, 'Read the report.');
        const corrected = send('corrected', named, 'Read the report.');
        const refusal = {
            issues: [expect.objectContaining({ path: ['sessionTitle'], message: expect.stringContaining('Keep the recipient') })],
        };
        if (transport === 'Local') {
            f.daemon.script.push(async () => proposeActions([first]), async () => proposeActions([wrong]),
                async () => {
                    expect(f.received).toEqual([]);
                    expect(heard).toEqual([]);
                    const outputs = f.daemon.bodies.at(-1)?.input.filter(item => item.type === 'function_call_output');
                    const result = JSON.parse(String(outputs?.find(item => item.call_id === wrong.id)?.output));
                    expect(result).toMatchObject({ errorCode: 'invalid_parameters', details: refusal });
                    expect(result.details).not.toHaveProperty('nextStep');
                    return proposeActions([corrected]);
                });
            await f.run('Ask Willow to read the report.', {
                onAssistantTurn: ({ assistantText }) => { if (assistantText) heard.push(assistantText); },
            });
        } else {
            const { run, decisionLedger } = await createHostedSendRepair(f, heard);
            const turn = decisionLedger.beginPersonTurn();
            await run('initial', turn, [first]);
            const wrongResult = await run('forgot-name', turn, [wrong]);
            expect(wrongResult.results).toMatchObject([{ errorCode: 'invalid_tool_call', errorDetails: refusal }]);
            expect(wrongResult.results[0]).not.toHaveProperty('errorDetails.nextStep');
            expect(f.received).toEqual([]);
            expect(heard).toEqual([]);
            await run('corrected', turn, [corrected]);
        }
        expect(f.received.map(({ sessionId, message }) => [sessionId, message])).toEqual([['willow', 'Read the report.']]);
        expect(f.pendingBySession.get('willow')?.enqueued.size).toBe(1);
    });

    describe.each(['Local', 'Hosted'] as const)('%s grouped Session sends', transport => {
        it.each([['Willow', 'Birch'], ['Birch', 'Willow']] as const)(
            'holds both refused recipients when %s comes before %s', async (first, second) => {
                const f = await createSessionSendTurnFixture(false, true);
                const send = (id: string, sessionTitle: string | null, message: string | number) =>
                    ({ id, action: { t: 'sendSessionMessage', args: { sessionTitle, reply: 'none', message } } });
                const initial = [send('first', first, 17), send('second', second, 19)];
                const wrongRepair = [send('open', null, 'Read the report.'), send('birch', 'Birch', 'Run checks.')];
                const heard: string[] = [];
                if (transport === 'Local') {
                    f.daemon.script.push(async () => proposeActions(initial), async () => proposeActions(wrongRepair),
                        async () => proposeActions(wrongRepair.map(call => ({ ...call, id: call.id + '-again' }))));
                    const run = (words: string) => f.run(words, {
                        onAssistantTurn: ({ assistantText }) => { if (assistantText) heard.push(assistantText); },
                    });
                    await run('Ask Willow to read the report and Birch to run checks.');
                    expect(f.received).toEqual([]);
                    expect(f.daemon.bodies).toHaveLength(3);
                    expect(heard).toEqual([expect.stringMatching(/session/i)]);
                    f.daemon.script.push(async () => proposeActions([
                        send('willow-new', 'Willow', 'Read the report.'), send('birch-new', 'Birch', 'Run checks.'),
                        send('open-new', null, 'Check the notes.'),
                    ]));
                    await run('Willow for the report, Birch for checks, and check the notes here.');
                } else {
                    const { run, decisionLedger } = await createHostedSendRepair(f, heard);
                    const turn = decisionLedger.beginPersonTurn();
                    await run('initial', turn, initial);
                    heard.length = 0;
                    await run('wrong-repair', turn, wrongRepair);
                    expect(f.received).toEqual([]);
                    expect(heard).toEqual([]);
                    await run('wrong-again', turn, wrongRepair.map(call => ({ ...call, id: call.id + '-again' })));
                    expect(f.received).toEqual([]);
                    const { t } = await import('@/text');
                    expect(heard).toEqual([expect.stringContaining(t('errors.sessionNotSelected'))]);
                    await run('new-words', decisionLedger.beginPersonTurn(), [
                        send('willow-new', 'Willow', 'Read the report.'), send('birch-new', 'Birch', 'Run checks.'),
                        send('open-new', null, 'Check the notes.'),
                    ]);
                }
                expect(f.received.map(({ sessionId, message }) => [sessionId, message])).toEqual([
                    ['willow', 'Read the report.'], ['birch', 'Run checks.'], ['streaming-target', 'Check the notes.'],
                ]);
                expect([...f.pendingBySession.values()].map(({ enqueued }) => enqueued.size)).toEqual([1, 1, 1]);
            },
        );
    });

    it('receives both original send receipts after Stop before handoff and does not send either input again', async () => {
        const { daemon, run, received, pending } = await createSessionSendTurnFixture(false);
        const actions = [sendCall('send-checks', 'Run the checks.'), sendCall('send-build', 'Build the UI.')];
        daemon.script.push(async () => proposeActions(actions));
        const stop = new AbortController();
        await expect(run('Ask for the checks and the build.', {
            signal: stop.signal, onToolResults: () => { stop.abort(); },
        })).rejects.toMatchObject({ name: 'AbortError' });
        expect(daemon.bodies).toHaveLength(1);
        expect(received.map(({ message }) => message)).toEqual(actions.map(({ action }) => action.args.message));
        expect(pending.enqueued.size).toBe(2);

        await run('What did you ask them to build?');
        const results = daemon.bodies[1]!.input.filter(item => item.type === 'function_call_output');
        expect(results.map(({ call_id, output }) => [call_id, JSON.parse(String(output)).localId]))
            .toEqual(actions.map(({ id }, index) => [id, received[index]!.localId]));
        await run('And what did you ask them to check?');
        expect(daemon.bodies[2]!.input.filter(item => item.type === 'function_call_output')).toEqual(results);
        expect(received).toHaveLength(2);
        expect(pending.enqueued.size).toBe(2);
    });

    it('gives a replacement Run the completed send as conversation context after Stop', async () => {
        const { daemon, run, received, pending } = await createSessionSendTurnFixture(false);
        const send = sendCall('old-run-send', 'Run the checks.');
        daemon.script.push(async () => proposeActions([send]));
        daemon.loseRunBeforeNextTurn();
        const stop = new AbortController();
        await expect(run('Ask them to run the checks.', {
            signal: stop.signal, onToolResults: () => { stop.abort(); },
        })).rejects.toMatchObject({ name: 'AbortError' });
        const firstRun = daemon.readRunId();
        expect(daemon.bodies).toHaveLength(1);

        await run('What did you ask for?');
        expect(daemon.readRunId()).not.toBe(firstRun);
        expect(daemon.bodies).toHaveLength(2);
        const carried = daemon.bodies[1]!.input.at(-1);
        expect(carried).toMatchObject({ role: 'user', content: expect.stringContaining('What did you ask for?') });
        const payload = JSON.stringify(carried);
        expect(payload.split(received[0]!.localId)).toHaveLength(2);
        expect(payload).not.toContain('interruptedEffectId');
        expect(payload).not.toContain(firstRun);
        expect(daemon.bodies[1]!.input.some(item => item.type === 'function_call_output')).toBe(false);
        expect(pending.enqueued.size).toBe(1);
        expect(received).toHaveLength(1);
    });

    it('receives the prior send result when new input starts before the continuation cancel is refused', async () => {
        const { daemon, run, received, pending } = await createSessionSendTurnFixture(false);
        const send = sendCall('send-checks-before-restart', 'Run the checks.');
        const continuationEntered = createDeferred<void>();
        const releaseProvider = createDeferred<void>();
        const cancelEntered = createDeferred<void>();
        const refuseCancel = createDeferred<void>();
        const dispatch = daemon.dispatch.bind(daemon);
        let cancelAttempts = 0;
        daemon.dispatch = async (method, input) => {
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL && ++cancelAttempts === 1) {
                cancelEntered.resolve(undefined);
                await refuseCancel.promise;
                return { ok: false, error: 'Socket not connected', errorCode: 'RPC_TRANSPORT_UNAVAILABLE' };
            }
            return await dispatch(method, input);
        };
        daemon.script.push(async () => proposeActions([send]), async signal => {
            continuationEntered.resolve(undefined);
            signal?.addEventListener('abort', () => releaseProvider.resolve(undefined), { once: true });
            await releaseProvider.promise;
            signal?.throwIfAborted();
        });
        const stop = new AbortController();
        const first = run('Run the checks, please.', { signal: stop.signal });
        let next: ReturnType<typeof run> | undefined;
        try {
            await Promise.race([continuationEntered.promise, first.then(() => { throw new Error('Expected the provider continuation'); })]);
            stop.abort();
            await expect(first).rejects.toMatchObject({ name: 'AbortError' });
            await cancelEntered.promise;
            next = run('What did you ask for?');
            void next.catch(() => {});
            await new Promise<void>(resolve => setImmediate(resolve));
            refuseCancel.resolve(undefined);
            await next;

            expect(cancelAttempts).toBe(2);
            expect(daemon.bodies).toHaveLength(3);
            const input = daemon.bodies[2]!.input;
            expect(input.filter(item => item.type === 'function_call_output')).toMatchObject([
                { call_id: send.id, output: expect.stringContaining(received[0]!.localId) },
            ]);
            expect(input.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('What did you ask for?') });
            expect(received).toHaveLength(1);
            expect(pending.enqueued.size).toBe(1);
        } finally {
            stop.abort();
            refuseCancel.resolve(undefined);
            releaseProvider.resolve(undefined);
            await Promise.allSettled([first, next]);
        }
    });

    it.each(['before', 'after'] as const)('reports an independent answer with a read %s an uncertain send through the Run', async readOrder => {
        const { daemon, run, received, pending } = await createSessionSendTurnFixture(true);
        const { t } = await import('@/text');
        const send = sendCall('real-uncertain-send', 'Please run the checks.');
        const read = { id: 'real-sibling-read', action: { t: 'listSessions', args: {} } };
        const actions = readOrder === 'before' ? [read, send] : [send, read];
        const premature = 'I sent the request.';
        const answer = 'Seven plus five is twelve.';
        daemon.script.push(async () => proposeActions(actions, premature), async () => providerSse({ type: 'response.output_text.delta', delta: answer }, {
            type: 'response.completed', response: { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] }] },
        }));
        const heard: string[] = [];
        const result = await run('Ask the Session to run the checks, list my Sessions, and tell me what seven plus five is.', {
            onOutputEvent: output => {
                for (const effect of output.effects) if (effect.kind === 'speak') heard.push(effect.text);
            },
            onAssistantTurn: ({ assistantText }) => { heard.push(assistantText); },
        });
        expect(result.toolResultBatches[0]?.find(({ t }) => t === send.action.t)?.result)
            .toMatchObject({ ok: true, status: 'outcomeUnknown' });
        expect(received.map(({ message }) => message)).toEqual(['Please run the checks.']);
        expect(pending.enqueued.size).toBe(1);
        expect(daemon.bodies).toHaveLength(2);
        expect(daemon.bodies[1]!.input.filter(item => item.type === 'function_call_output').map(item => item.call_id))
            .toEqual(actions.map(({ id }) => id));
        expect(heard.join(' ').split(t('session.askRecord.unsure'))).toHaveLength(2);
        expect(heard.join(' ').split(answer)).toHaveLength(2);
    });

    it('answers the first words after the computer restarted once, on a new Run', async () => {
        const f = await createSharedPictureFixture('unsupported', false, false);
        try {
            await f.say('Before the restart.');
            const before = f.daemon.readRunId();
            await f.daemon.restart();
            await f.retry();

            await f.say('After the restart.');
            expect(f.daemon.bodies).toHaveLength(2);
            expect(JSON.stringify(f.daemon.bodies[1]).match(/After the restart\./g)).toHaveLength(1);
            expect(f.daemon.readRunId()).not.toBe(before);
            await f.say('And again.');
            expect(f.daemon.bodies).toHaveLength(3);
        } finally {
            await f.close();
        }
    });

    it('gives a new Run the earlier words as past conversation and the present ones only as the turn', async () => {
        const f = await createSharedPictureFixture('unsupported', false, true, 'replay');
        try {
            await f.say('Before the restart.');
            await f.daemon.restart();
            await f.retry();
            await f.say('After the restart.');

            const past = f.daemon.pastWordsByStart.at(-1)!.join();
            expect(past).toContain('Before the restart.');
            expect(past).not.toContain('After the restart.');
            expect(JSON.stringify(f.daemon.bodies[1]).match(/After the restart\./g)).toHaveLength(1);
            expect(f.daemon.transcriptWords.join().match(/After the restart\./g)).toHaveLength(1);
        } finally {
            await f.close();
        }
    });

    it.each([
        ['kept', 'execution_run_not_allowed'],
        ['gone', 'execution_run_not_found'],
        ['away', 'RPC_METHOD_NOT_AVAILABLE'],
    ] as const)('does not repeat a turn the computer had accepted when it restarted (%s)', async (record, rpcErrorCode) => {
        const f = await createSharedPictureFixture('unsupported', false, false);
        try {
            const before = f.daemon.readRunId();
            f.daemon.restartBeforeNextRead(record);
            await expect(f.ask('Do it once.')).rejects.toMatchObject({ rpcErrorCode });
            expect(f.daemon.bodies.length).toBeLessThanOrEqual(1);
            expect(f.daemon.readRunId()).toBe(before);
        } finally {
            await f.close();
        }
    });

    it('says the turn was stopped when somebody stopped its retained Run before input', async () => {
        const daemon = await createPictureTurnDaemon('unsupported');
        const f = await createStreamingFixture({ daemon });
        const runId = daemon.readRunId();
        await expect(daemon.dispatch(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId }))
            .resolves.toMatchObject({ ok: true, status: 'cancelled' });

        const { sendLocalVoiceAgentTextTurn } = await import('@/voice/local/localVoiceEngine');
        await expect(sendLocalVoiceAgentTextTurn(f.controlSessionId, 'After Stop.', {
            localId: 'stopped-voice-input', deliveryCommand: 'interrupt_and_send',
        }, async () => {})).rejects.toThrow();

        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
        const { projectVoiceAttemptPresentation } = await import('@/components/voice/attempt/projectVoiceAttemptPresentation');
        const { resolveVoiceAttemptControl } = await import('@/components/voice/attempt/resolveVoiceAttemptControl');
        const { t } = await import('@/text');
        const snapshot = deriveLocalVoiceSessionSnapshot('local_conversation', 'local', voiceConversationRuntimeMachine.getSnapshot());
        const presentation = projectVoiceAttemptPresentation({
            ...snapshot, attemptId: 'stopped-voice', ended: false,
            control: resolveVoiceAttemptControl({ status: snapshot.status, startAdmitted: false, canStop: snapshot.canStop,
                muted: false, capturing: false, surfaceState: 'error', tone: 'error', sessionId: f.controlSessionId, hasRecovery: false }),
            recoveryAction: snapshot.errorRecoveryAction ?? null,
            recoveryContext: { connectRecoveryTarget: { kind: 'default' }, runtimeRecoveryTarget: null,
                attemptSessionId: f.controlSessionId, startSessionId: f.controlSessionId, globalStartAuthorized: false },
            serviceTitle: 'Voice', agentTitle: null, agentMachineLabel: null,
        });
        expect(daemon.bodies).toHaveLength(0);
        expect(daemon.readRunId()).toBe(runId);
        expect(presentation.failureMessage).toBe(t('session.runtimeFailure.inputStopped'));
    });

    it('shows Retry and releases an unconfirmed pending turn when settlement cannot reach Home', async () => {
        const daemon = await createPictureTurnDaemon('unsupported');
        let dropRead = true;
        const settlementAttempts: string[] = [];
        const f = await createStreamingFixture({
            daemon: { ...daemon, async dispatch(method, input) {
                const reply = daemon.dispatch(method, input);
                if (dropRead && method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ) {
                    dropRead = false;
                    void reply.catch(() => {});
                    throw new Error('socket has been disconnected');
                }
                return await reply;
            } },
            beforePendingRequest(path, init) {
                if (init?.method !== 'POST' || !path.includes('/delivery/')) return;
                settlementAttempts.push(path);
                throw new TypeError('Failed to fetch');
            },
        });
        daemon.script.push(async signal => {
            await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
            signal?.throwIfAborted();
        });

        const { sendLocalVoiceAgentTextTurn } = await import('@/voice/local/localVoiceEngine');
        await expect(sendLocalVoiceAgentTextTurn(f.controlSessionId, 'After changing networks.')).rejects.toThrow();

        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        expect(voiceConversationRuntimeMachine.getSnapshot().error).toMatchObject({
            recoveryAction: 'retry', failureCause: { errorCode: 'server_unreachable' },
        });
        expect(settlementAttempts.map(path => path.split('/').at(-1))).toContain('block');
        expect(daemon.transcriptWords).toHaveLength(0);
        const pending = f.storage.getState().sessionPending[f.binding.conversationSessionId!]?.messages[0];
        expect(pending).toBeDefined();
        const { getPendingMessageVisualState } = await import('@/components/sessions/pending/pendingMessageVisualState');
        expect(getPendingMessageVisualState(pending!)).toMatchObject({ kind: 'blocked' });
    });

    it.each(['still thinks', 'finished unread'] as const)('answers the next words after the Home was away during a turn (%s)', async progress => {
        const f = await createSharedPictureFixture('unsupported', false, false);
        let answer!: () => void;
        try {
            f.daemon.script.push(async signal => {
                await new Promise<void>(resolve => {
                    answer = resolve;
                    signal?.addEventListener('abort', () => resolve(), { once: true });
                });
                signal?.throwIfAborted();
            });
            const first = f.ask('Do it once.').then(() => null, (error: unknown) => error);
            await vi.waitFor(() => expect(f.daemon.bodies).toHaveLength(1));
            const run = f.daemon.readRunId();
            f.daemon.loseHome();
            expect(await first).toMatchObject({ rpcErrorCode: 'RPC_TRANSPORT_UNAVAILABLE' });
            if (progress === 'finished unread') {
                answer();
                await vi.waitFor(() => expect(f.daemon.transcript).toHaveLength(1));
            }
            f.daemon.returnHome();
            await f.retry();

            await f.ask('And the next words.');
            expect(f.daemon.bodies).toHaveLength(2);
            expect(JSON.stringify(f.daemon.bodies[1]).match(/And the next words\./g)).toHaveLength(1);
            expect(f.daemon.readRunId()).toBe(run);
        } finally {
            await f.close();
        }
    });

    it('keeps admitted words in the conversation and retries after a Provider shutdown refusal', async () => {
        const daemon = await createPictureTurnDaemon('unsupported');
        const f = await createStreamingFixture({ daemon });
        const { providerBrokerApplicationFailureBody, providerBrokerApplicationFailureHeaders } =
            await import('../../../../../cli/src/providers/broker/providerBrokerApplicationFailure');
        const unavailable = { ok: false, reasonCode: 'execution_run_authority_unavailable' } as const;
        daemon.script.push(async () => Response.json(providerBrokerApplicationFailureBody(unavailable, undefined),
            { status: 503, headers: providerBrokerApplicationFailureHeaders(unavailable) }));
        const { sendLocalVoiceAgentTextTurn } = await import('@/voice/local/localVoiceEngine');
        await expect(sendLocalVoiceAgentTextTurn(f.controlSessionId, 'Keep these words.')).rejects.toThrow();
        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        expect(voiceConversationRuntimeMachine.getSnapshot().error).toMatchObject({
            reason: 'machine_offline', recoveryAction: 'retry',
            failureCause: { errorCode: 'execution_run_authority_unavailable' },
        });
        expect(daemon.transcriptWords).toEqual([expect.stringContaining('Keep these words.')]);
        expect(daemon.bodies).toHaveLength(1);

        await f.transport.ensureRunningAndMaybeWelcome(f.controlSessionId);
        expect(daemon.bodies).toHaveLength(1);
        await sendLocalVoiceAgentTextTurn(f.controlSessionId, 'The next words.');
        expect(daemon.bodies).toHaveLength(2);
        const nextModelRequest = JSON.stringify(daemon.bodies[1]);
        expect(nextModelRequest.match(/The next words\./g)).toHaveLength(1);
        expect(nextModelRequest).not.toContain('Keep these words.');
        expect(daemon.transcriptWords).toEqual([
            expect.stringContaining('Keep these words.'),
            expect.stringContaining('The next words.'),
        ]);
    });

    it('answers the first words after a silence so long that the computer ended the Run', async () => {
        const f = await createSharedPictureFixture('unsupported', false, true, 'replay', 1);
        try {
            // The fixture's first Run began before the short idle time was set.
            await f.daemon.restart('gone');
            await f.say('Hello.');
            const before = f.daemon.readRunId();
            await vi.waitFor(() => expect(f.daemon.readRunStatus()).toBe('cancelled'), { timeout: 5_000 });

            await f.say('Are you still there?');
            expect(f.daemon.readRunId()).not.toBe(before);
            expect(f.daemon.bodies).toHaveLength(2);
            expect(JSON.stringify(f.daemon.bodies[1]).match(/Are you still there\?/g)).toHaveLength(1);
            expect(f.daemon.pastWordsByStart.at(-1)!.join()).not.toContain('Are you still there?');
        } finally {
            await f.close();
        }
    });

    it('keeps a refusal of a running Run a refusal', async () => {
        const f = await createSharedPictureFixture('unsupported', false, false);
        try {
            const before = f.daemon.readRunId();
            await expect(f.transport.sendTurn(f.controlSessionId, 'Keep these words.', {
                userTranscript: { mode: 'persist', localId: 'refused-words' },
            })).rejects.toMatchObject({ rpcErrorCode: 'execution_run_not_allowed' });
            expect(f.daemon.bodies).toHaveLength(0);
            expect(f.daemon.readRunId()).toBe(before);
        } finally {
            await f.close();
        }
    });

    it('tells the replacement Run that the shared picture was unavailable after a pre-acceptance loss', async () => {
        const f = await createSharedPictureFixture('supported', false, false);
        const words = 'What does the new shared picture say?';
        try {
            await f.share();
            f.daemon.loseRunBeforeNextTurn();
            await f.ask('What does the original shared picture say?');
            expect(JSON.stringify(f.daemon.bodies[0])).toContain('data:image/png;base64,AQID');
            const priorRun = f.daemon.readRunId();
            f.markHeldPicture('CA==');

            await f.ask(words);

            expect(f.daemon.readRunId()).not.toBe(priorRun);
            expect(f.daemon.bodies).toHaveLength(2);
            const replacement = JSON.stringify(f.daemon.bodies[1]);
            expect(replacement.split(words)).toHaveLength(2);
            expect(replacement).not.toContain('data:image/');
            expect(/shared picture.*unavailable/i.test(replacement)).toBe(true);
        } finally {
            await f.close();
        }
    });

    it('does not send the shared picture again after the Run accepted the turn', async () => {
        const f = await createSharedPictureFixture('supported', false, false);
        try {
            await f.share();
            const priorRun = f.daemon.readRunId();
            const providerReceivedPicture = createDeferred<void>();
            f.daemon.script.push(async () => { providerReceivedPicture.resolve(); });
            f.daemon.restartBeforeNextRead('gone', providerReceivedPicture.promise);
            await expect(f.ask('Read the shared picture once.')).rejects.toMatchObject({ rpcErrorCode: 'execution_run_not_found' });
            expect(f.daemon.readRunId()).toBe(priorRun);
            expect(f.daemon.bodies).toHaveLength(1);
            expect(JSON.stringify(f.daemon.bodies[0])).toContain('data:image/png;base64,AQID');
        } finally {
            await f.close();
        }
    });

    it('sends distinct pictures for identical speech and tells the model when the shared picture could not be read', async () => {
        const { daemon, share, markHeldPicture, ask, failNextPictureRead, stopSharing, close } = await createSharedPictureFixture('supported');
        const words = 'What does this say?';
        try {
            await share();
            await ask(words);
            markHeldPicture('CA==');
            await ask(words);
            markHeldPicture('Bw==');
            failNextPictureRead();
            await ask(words);

            expect(daemon.bodies).toHaveLength(3);
            expect(JSON.stringify(daemon.bodies[0])).toContain('data:image/png;base64,AQID');
            expect(JSON.stringify(daemon.bodies[1])).toContain('data:image/png;base64,BAUG');
            const failedRequest = JSON.stringify(daemon.bodies[2]);
            expect(failedRequest).toContain(words);
            expect(failedRequest).not.toContain('data:image/');
            expect(failedRequest).toMatch(/shared picture.*unavailable/i);

            await stopSharing();
            const plain = 'How many seconds are in an hour?';
            await ask(plain);
            expect(daemon.bodies).toHaveLength(4);
            const plainRequest = JSON.stringify(daemon.bodies[3]?.input.at(-1));
            expect(plainRequest).toContain(plain);
            expect(plainRequest).not.toMatch(/data:image\/|shared picture.*unavailable/i);
            expect(daemon.transcript.map(turn => turn.user.text)).toEqual([words, words, words, plain]);
        } finally {
            await close();
        }
    });
    it.each(['supported', 'unsupported'] as const)('asks about a share made before the Run is ready only when the Run says whether it takes pictures (%s)', async imageInput => {
        const f = await createSharedPictureFixture(imageInput);
        const answer = f.daemon.answer;
        let ready = () => {};
        try {
            await f.transport.stop(f.controlSessionId);
            const started = new Promise<void>(resolve => { ready = resolve; });
            let starts = 0;
            f.daemon.answer = async function (method, input) {
                if (method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START
                    || method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1) { starts++; await started; }
                return await answer.call(this, method, input);
            };
            const starting = f.transport.ensureRunning(f.controlSessionId);
            await vi.waitFor(() => expect(starts).toBe(1));
            // The person shares while the call already listens and its Run still starts.
            const sharing = f.share();
            await new Promise(resolve => setTimeout(resolve, 50));
            expect(f.shareQuestions()).toBe(0);
            ready();
            await Promise.all([starting, sharing]);
            expect(starts).toBe(1);

            await f.say('What is on it?');
            const heard = JSON.stringify(f.daemon.bodies.at(-1));
            if (imageInput === 'supported') expect(heard).toContain('input_image');
            else expect(heard).not.toContain('input_image');
        } finally {
            ready();
            f.daemon.answer = answer;
            await f.close();
        }
    });

    it.each(['supported', 'unsupported'] as const)('discloses and sends a shared drawing only to the admitted image model (%s)', async imageInput => {
        const { daemon, share, ask, close } = await createSharedPictureFixture(imageInput);
        try {
            await share();
            await ask('What is this?');
            const firstRequest = JSON.stringify(daemon.bodies[0]);
            expect(firstRequest).toContain('What is this?');
            expect(firstRequest.split('data:image/')).toHaveLength(imageInput === 'supported' ? 2 : 1);
            if (imageInput === 'supported') expect(firstRequest).toContain('data:image/png;base64,AQID');

            const { usePrivateEntry } = await import('@/components/ui/forms/privateEntry');
            function PasswordField() {
                usePrivateEntry(true);
                return null;
            }
            const form = await renderScreen(React.createElement(PasswordField));
            try {
                await ask('Without the password');
                const passwordRequest = JSON.stringify(daemon.bodies[1]);
                expect(passwordRequest).toContain('Without the password');
                expect(passwordRequest).not.toContain('data:image/');
            } finally {
                await form.unmount();
            }
            expect(daemon.transcript[0]).toMatchObject({
                user: { text: 'What is this?' }, assistant: { text: 'Answer from the provider.' },
            });
            expect(JSON.stringify(daemon.transcript)).not.toContain('AQID');
        } finally {
            await close();
        }
    });

    it('preserves both authors between turns and applies a follow-up to the Voice arrow only', async () => {
        const f = await createSharedPictureFixture('supported');
        try {
            await f.share();
            f.markHeldPicture('CA==', false);
            f.setPersonDrawing(true);
            const arrow = { id: 'answer-arrow', kind: 'arrow', from: { x: 0, y: 0 }, to: { x: 500, y: 500 }, color: 'blue', size: 'm' };
            let modelArguments: { parameters: object; target: Record<string, unknown> } | undefined;
            const modelCaptures: string[] = [];
            const modelPictures: Array<{ imageUrl?: string; note?: string }> = [];
            const annotate = (callId: string, change: object, named = false) => async () => {
                const request = f.daemon.bodies.at(-1)!;
                const content = request.input.at(-1)?.content as Array<{ type: string; text?: string; image_url?: string }>;
                const image = Array.isArray(content) ? content.findIndex(part => part.type === 'input_image') : -1;
                const note = image >= 0 ? content[image + 1]?.text : undefined;
                modelPictures.push({ imageUrl: content?.[image]?.image_url, note });
                const captureRef = note?.match(/^Capture ID: (.+)$/m)?.[1];
                if (!captureRef) return;
                modelCaptures.push(captureRef);
                if (named) {
                    const tool = request.tools?.find(({ name }) => name === 'media_annotation_apply');
                    if (!tool) return;
                    const target = JSON.parse(note?.match(/Use target (\{[^\n]*?\})/)?.[1] ?? 'null');
                    modelArguments = { parameters: tool.parameters, target };
                    return { callId, name: tool.name, arguments: { target, ...change } };
                }
                return { callId, action: { t: 'action_execute', args: {
                    actionId: 'media.annotation.apply', input: { target: { kind: 'capture', captureRef }, ...change },
                } } };
            };
            f.daemon.script.push(annotate('draw', { operations: [{ kind: 'mark.add', mark: arrow }] }, true));
            await f.say('Where do I click? Draw an arrow.');
            expect(modelPictures[0]?.imageUrl).toBe('data:image/png;base64,CA==');
            expect(modelPictures[0]?.note).toContain('media_annotation_apply');
            expect(modelPictures[0]?.note).not.toContain(getVoiceActionFunctionTool().name);
            expect(modelArguments).toBeDefined();
            const { compilePluginJsonSchema } = await import('@happier-dev/plugin-sdk/manifest');
            const { $schema: _dialect, ...schema } = modelArguments!.parameters as Record<string, unknown>;
            const validate = compilePluginJsonSchema(schema);
            const { target } = modelArguments!;
            const operations = [{ kind: 'mark.add', mark: arrow }];
            expect(validate({ target: { ...target, kind: 'picture' }, operations })).toBe(false);
            expect(validate({ target, operations: [{}] })).toBe(false);
            expect(validate({ target, operations })).toBe(true);
            expect(f.readShownPicture()).toMatchObject({
                picture: { id: modelCaptures[0] },
                person: { marks: [{ id: 'circle' }] },
                voice: { marks: [{ ...arrow, to: { x: 2, y: 1 } }] },
            });
            f.daemon.script.push(annotate('move', { operations: [
                { kind: 'mark.update', mark: { ...arrow, to: { x: 750, y: 1000 } } },
            ] }));
            await f.say('Move that arrow.');
            expect(modelPictures[1]?.note).toContain('circle');
            expect(modelPictures[1]?.note).toContain(arrow.id);
            expect(f.readShownPicture()).toMatchObject({
                person: { marks: [{ id: 'circle' }] },
                voice: { marks: [{ ...arrow, to: { x: 3, y: 2 } }] },
            });
            f.daemon.script.push(annotate('clear', { reset: true }));
            await f.say('Take that arrow away.');
            expect(modelCaptures).toEqual(['CA==', 'CA==', 'CA==']);
            expect(modelPictures[2]?.note).toContain('mark.remove');
            expect(f.readShownPicture()).toMatchObject({
                picture: { id: modelCaptures[0] }, voice: { marks: [] }, person: { marks: [{ id: 'circle' }] },
            });
            await f.say('Thanks.');
            // Removing the Voice arrow is a drawing change. The following untouched turn sends no picture.
            const firstAfterReset = f.daemon.bodies.at(-1);
            expect(JSON.stringify(firstAfterReset)).toContain('data:image/png;base64,CA==');
            const next = f.daemon.bodies.length;
            f.setPersonDrawing(false);
            await f.say('One last question.');
            const untouchedTurn = JSON.stringify(f.daemon.bodies[next]);
            expect(untouchedTurn).toContain('One last question.');
            expect(untouchedTurn).not.toContain('data:image/png;base64,CA==');
            await f.stopSharing();
            expect(f.readShownPicture()).toBeUndefined();
        } finally {
            await f.close();
        }
    });

    it.each(['app', 'computer'] as const)('sends an ordinary picture when the %s predates picture annotations', async peer => {
        const f = await createSharedPictureFixture('supported');
        try {
            f.daemon.usePreviousPeer(peer);
            await f.share();
            f.markHeldPicture('CA==', false);
            await f.say('What is in this picture?');
            expect(f.daemon.bodies).toHaveLength(1);
            const request = JSON.stringify(f.daemon.bodies[0]);
            expect(request).toContain('data:image/png;base64,CA==');
            expect(request).not.toContain('Capture ID:');
            expect(request).not.toContain('To point something out');
        } finally {
            await f.close();
        }
    });

    it.each(['supported', 'unsupported'] as const)('sends a covered picture for typed and spoken questions only while shared and supported (%s)', async imageInput => {
        const { daemon, share, markHeldPicture, type, say, pending, stopSharing, close } = await createSharedPictureFixture(imageInput);
        try {
            await expect(type('Hello')).resolves.toEqual({ status: 'accepted' });
            await share();
            const question = 'What does this say?';
            await expect(type(question)).resolves.toEqual({ status: 'accepted' });
            markHeldPicture();
            await say(question);
            await stopSharing();
            await expect(type(question)).resolves.toEqual({ status: 'accepted' });
            await say(question);

            expect(daemon.bodies).toHaveLength(5);
            const expected = ['Hello', question, question, question, question];
            for (const [index, words] of expected.entries()) {
                const request = JSON.stringify(daemon.bodies[index]);
                expect(request).toContain(words);
                const seesPicture = imageInput === 'supported' && (index === 1 || index === 2);
                expect(request.match(/data:image\/[^" ]+/g) ?? []).toEqual(seesPicture ? ['data:image/png;base64,AQID'] : []);
                expect(request).not.toContain('Capture ID:');
                expect(request).not.toContain('To point something out');
            }
            const userHistory = [...pending.enqueued.values()];
            expect(userHistory).toHaveLength(expected.length);
            for (const [index, words] of expected.entries()) {
                expect(JSON.stringify(userHistory[index]?.content)).toContain(words);
            }
            expect(daemon.assistantHistory.map(message => message.text)).toEqual(expected.map(() => 'Answer from the provider.'));
            expect(JSON.stringify({ userHistory, assistantHistory: daemon.assistantHistory })).not.toMatch(/data:image\/|AQID|CQ==/);
        } finally {
            await close();
        }
    });
    it('sends the shown words only when they differ from the turn, and the transcript shows the same words', async () => {
        const daemon = await createPictureTurnDaemon('unsupported');
        const starts: Array<ReturnType<typeof ExecutionRunTurnStreamStartRequestSchema.parse>> = [];
        const f = await createStreamingFixture({ persistent: true, daemon: { ...daemon, dispatch(method, input) {
            if (method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START || method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2) {
                starts.push(ExecutionRunTurnStreamStartRequestSchema.parse(input));
            }
            return daemon.dispatch(method, input);
        } } });
        const { formatVoiceToolResultsFollowUp } = await import('@happier-dev/protocol/voice/toolResultsChannel');
        const results = formatVoiceToolResultsFollowUp({ toolResults: [{ t: 'listSessions', args: {}, result: { count: 2 } }] });
        await f.transport.sendTurn(f.controlSessionId, 'An ordinary question');
        f.transport.appendAttemptContextUpdate(f.controlSessionId, 'PRIVATE_CONTEXT_SENTINEL');
        await f.transport.sendTurn(f.controlSessionId, 'A question with context');
        await f.transport.sendTurn(f.controlSessionId, results, { userTranscript: { mode: 'suppress' } });

        expect(starts.map(start => [start.message, start.displayMessage])).toEqual([
            ['An ordinary question', undefined],
            [expect.stringContaining('PRIVATE_CONTEXT_SENTINEL'), 'A question with context'],
            [results, undefined],
        ]);
        expect(daemon.transcript.map(turn => turn.user.text)).toEqual(['An ordinary question', 'A question with context']);
        expect(JSON.stringify(daemon.assistantHistory)).not.toContain('listSessions');
    });
    it.each([true, false])('does not visit loaded transcript rows before an ordinary turn (streaming=%s)', async streaming => {
        const f = await createStreamingFixture({ streaming });
        let idReads = 0;
        const messages = Array.from({ length: 2_000 }, (_, index): Message => ({
            get id() { idReads += 1; return `historical-${index}`; },
            kind: 'agent-text', text: 'Earlier answer.', seq: index + 1, localId: null, createdAt: index,
        }));
        f.storage.setState({ sessionMessages: { ...f.storage.getState().sessionMessages,
            [f.fixture.sessionId]: createSessionMessagesFixture({
                messageIdsOldestFirst: messages.map(message => message.id),
                messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
            }),
        } });
        idReads = 0;
        await expect(f.transport.sendTurn(f.controlSessionId, 'hello')).resolves.toEqual({
            assistantText: 'assistant reply', actions: [],
        });
        expect(idReads).toBe(0);
        expect(f.starts).toHaveLength(1);
    });
    it.each(['person', 'synthetic'] as const)('exposes only the active host turn origin to shared MCP Actions (%s)', async turnOrigin => {
        const f = await createStreamingFixture();
        const playHostText = async () => ({ status: 'completed' as const });
        let readDuringTurn = false;
        f.beforeRead(() => {
            expect(f.transport.readVoiceAgentHandle(f.controlSessionId)?.toolTurnContext?.current).toEqual({ turnOrigin, playHostText });
            readDuringTurn = true;
        });
        await f.transport.sendTurn(f.controlSessionId, 'hello', { turnOrigin, playHostText });
        expect(readDuringTurn).toBe(true);
        expect(f.transport.readVoiceAgentHandle(f.controlSessionId)?.toolTurnContext?.current).toBeUndefined();
    });
    it('publishes actual bootstrap instruction delivery while the current local attempt connects', async () => {
        const { voiceConversationRuntimeMachine: machine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
        machine.reset();
        machine.transitionToConnecting({ controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
        onTestFinished(() => machine.reset());
        const f = await createStreamingFixture({ target: true, bootstrapReceipt: true });
        expect(machine.getSnapshot().preparedInstructionsFor).toEqual({
            serverId: f.fixture.handle.accountLifetime.scope.serverId, sessionId: 'streaming-target' });
    });
    it.each([true, false])('projects actual delivered instructions through local tool delivery (streaming=%s)', async streaming => {
        const f = await createStreamingFixture({ streaming, target: true });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const receipt = { serverId: captureActiveServerAccountScopeLifetime()!.scope.serverId, sessionId: 'streaming-target' };
        f.setPreparedInstructionsFor(receipt);
        const { sendVoiceTextTurn } = await import('@/voice/local/sendVoiceTextTurn');
        const { createVoicePlaybackController } = await import('@/voice/runtime/playback/VoicePlaybackController');
        const { voiceConversationRuntimeMachine: machine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        machine.reset();
        onTestFinished(() => machine.reset());
        const { deriveLocalVoiceSessionSnapshot } = await import('@/voice/runtime/machine/deriveLocalVoiceSessionSnapshot');
        const { readLocalConversationVoiceSettings, writeVoiceProviderSettingsConfig } = await import('@/sync/domains/settings/voiceSettings');
        const settings = f.storage.getState().settings;
        const local = readLocalConversationVoiceSettings(settings.voice);
        await sendVoiceTextTurn({ sessionId: f.controlSessionId, settings: { ...settings, voice:
            writeVoiceProviderSettingsConfig(settings.voice, 'local_conversation', { ...local, tts: { ...local.tts, autoSpeakReplies: false } }) },
            userText: 'hello', playbackController: createVoicePlaybackController(), voiceAgentSessions: f.transport,
            durableDispatch: { localId: 'receipt-local', deliveryCommand: 'interrupt_and_send' } });
        expect(deriveLocalVoiceSessionSnapshot('local_conversation', 'local', machine.getSnapshot()).preparedInstructionsFor).toEqual(receipt);
        machine.transitionToEnding({ controlSessionId: f.controlSessionId });
        expect(machine.getSnapshot().preparedInstructionsFor).toBeUndefined();
    });
    it.each([
        { streaming: true, anchor: 'none' },
        { streaming: false, anchor: 'none' },
        { streaming: true, anchor: 'missing' },
        { streaming: false, anchor: 'missing' },
        { streaming: true, anchor: 'admitted' },
        { streaming: false, anchor: 'admitted' },
        { streaming: true, anchor: 'answered' },
        { streaming: false, anchor: 'answered' },
    ] as const)('recovers only current anchored text after delayed history hydration (streaming=$streaming, anchor=$anchor)', async ({ streaming, anchor }) => {
        const f = await createStreamingFixture({ streaming });
        f.setEvents([{ t: 'done', assistantText: '', actions: [] }]);
        const oldReply = { id: 'old-reply', kind: 'agent-text', text: 'An earlier answer.', seq: 16, localId: null, createdAt: 1 } satisfies Message;
        const user = { id: 'current-user', kind: 'user-text', text: 'My new question.', seq: 17, localId: 'voice-input', createdAt: 2 } satisfies Message;
        const reply = { id: 'current-reply', kind: 'agent-text', text: 'The current answer.', seq: 18, localId: null, createdAt: 3 } satisfies Message;
        // The external daemon/read boundary releases persisted history only after
        // the wrapper has captured its baseline and admitted the current input.
        f.beforeRead(() => {
            const messages = [oldReply, ...(anchor === 'admitted' || anchor === 'answered' ? [user] : []), ...(anchor === 'answered' ? [reply] : [])];
            f.storage.setState({ sessionMessages: { ...f.storage.getState().sessionMessages,
                [f.fixture.sessionId]: createSessionMessagesFixture({
                    messageIdsOldestFirst: messages.map(message => message.id),
                    messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
                }),
            } });
        });
        await expect(f.transport.sendTurn(f.controlSessionId, user.text, anchor === 'none'
            ? undefined : { userTranscript: { mode: 'persist', localId: user.localId } })).resolves.toEqual({
            assistantText: anchor === 'answered' ? reply.text : '', actions: [],
        });
    });

    it('delivers a carrier Voice Agent turn when its coding target has no terminal-control surface', async () => {
        const f = await createStreamingFixture({ target: true, targetWithoutTerminal: true });
        await expect(f.transport.sendTurn(f.controlSessionId, 'hello')).resolves.toEqual({
            assistantText: 'assistant reply', actions: [],
        });
        expect(f.starts).toEqual([expect.objectContaining({ runId: 'streaming-run' })]);
        expect(f.rpc.readRetainedRun()?.status).toBe('running');
    });

    it('sends ordinary input without recovery intent while the retained RPC Session is stale', async () => {
        const f = await createStreamingFixture({ persistent: true, staleRpc: true });
        const { voiceSessionBindingStore, bindVoiceRuntimeAttemptBinding, createVoiceRuntimeAttemptBindingOwner } = await import('@/voice/binding/voiceConversationBindingStore');
        const original = voiceSessionBindingStore.getState().getByControlSessionId(f.controlSessionId);
        if (!original) throw new Error('Actual retained control binding unavailable');
        bindVoiceRuntimeAttemptBinding({ owner: createVoiceRuntimeAttemptBindingOwner(), binding: {
            ...original, conversationSessionId: 'current-resume-publication',
            conversationSessionAddress: { ...original.conversationSessionAddress, sessionId: 'current-resume-publication' },
            updatedAt: original.updatedAt + 1,
        } });
        onTestFinished(() => voiceSessionBindingStore.getState().unbind('current-resume-publication'));
        // The canonical Home boundary may wrap SDK acknowledgements to retain
        // the socket's principal. Observe that actual outer boundary directly.
        const emissions = [...new Set(f.fixture.rpcSockets)].map(socket => {
            const emission = vi.spyOn(socket, 'emitWithAck');
            onTestFinished(() => emission.mockRestore());
            return emission;
        });
        expect((await f.transport.sendTurn(f.controlSessionId, 'hello')).assistantText).toBe('assistant reply');
        expect(f.starts).toEqual([expect.objectContaining({ runId: 'streaming-run' })]);
        expect(f.starts[0]).not.toHaveProperty('resume');
        const startMethods = emissions.flatMap(emission =>
            emission.mock.calls.flatMap(([event, payload]) => {
                if (event !== 'rpc-call' || !payload || typeof payload !== 'object' || !('method' in payload)
                    || typeof payload.method !== 'string' || !payload.method.endsWith(`:${SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START}`)) return [];
                return [payload.method];
            }));
        expect(startMethods).toEqual([`${f.fixture.sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START}`]);
    });

    it.each([true, false])('preserves process-local effect identity when eager speech is %s', async streaming => {
        const f = await createStreamingFixture({ streaming });
        f.setEvents([
            { t: 'voice_output', output: { v: 1, kind: 'side_effect', turnId: 'streaming-turn', seq: 0,
                effectId: 'effect-normalized', action: { t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Do it' } } } },
            { t: 'voice_output', output: { v: 1, kind: 'turn_final', turnId: 'streaming-turn', seq: 1, text: 'Working on it.' } },
        ]);
        const result = await f.transport.sendTurn(f.controlSessionId, 'hello');
        expect(result).toEqual({ assistantText: 'Working on it.', actions: [{ t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Do it' } }] });
        expect(readVoiceAgentActionEffectId(result.actions[0])).toBe('effect-normalized');
    });

    it('uses the canonical client read-loop and distinct client-turn effect identity when eager speech is disabled', async () => {
        const f = await createStreamingFixture({ streaming: false });
        f.setEvents([{ t: 'done', assistantText: 'legacy reply', actions: [{ t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Legacy action' } }] }]);
        const first = await f.transport.sendTurn(f.controlSessionId, 'hello');
        const second = await f.transport.sendTurn(f.controlSessionId, 'again');
        expect(first).toEqual({ assistantText: 'legacy reply', actions: [{ t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Legacy action' } }] });
        expect(readVoiceAgentActionEffectId(first.actions[0])).toBe(`${f.fixture.sessionId}:client:1:0`);
        expect(readVoiceAgentActionEffectId(second.actions[0])).toBe(`${f.fixture.sessionId}:client:2:0`);
        expect(f.reads.map(read => read.cursor)).toEqual([0, 0]);
        expect(f.starts.every(start => start.resume !== true)).toBe(true);
    });

    it('injects only the latest automatic UI projection beside one deferred redacted Session context', async () => {
        const f = await createStreamingFixture({ streaming: false, target: true });
        f.setPrivacy('automatic');
        const ui = await mountAutomaticUiContext();
        const oldUpdate = ui.read();
        f.transport.appendAutomaticUiContextUpdate(f.controlSessionId, oldUpdate);
        const latestUpdate = await ui.navigate();
        expect(latestUpdate).not.toBe(oldUpdate);
        f.transport.appendAutomaticUiContextUpdate(f.controlSessionId, latestUpdate);
        await f.transport.sendTurn(f.controlSessionId, 'hello');
        await f.transport.sendTurn(f.controlSessionId, 'again');
        const payload = f.starts[0]?.message ?? '';
        // A call starts without Session names; Voice looks one up when the person asks.
        expect(payload).not.toContain('STREAMING_TARGET_SENTINEL');
        expect(payload.match(/THIS IS THE CURRENT TARGET SESSION/g)).toHaveLength(1);
        expect(payload).not.toContain('STREAMING_PATH_SENTINEL');
        expect(payload).toContain(latestUpdate);
        expect(payload).not.toContain(oldUpdate);
        expect(payload).not.toContain('PRIVATE_UI_ENTITY_SENTINEL');
        expect(payload.match(/CURRENT UI CONTEXT/g)).toHaveLength(1);
        expect(f.starts[1]?.displayMessage).toBe('again');
        expect(f.starts[1]?.message).toContain('omit sessionId');
        expect(f.starts[1]?.message).not.toContain('STREAMING_TARGET_SENTINEL');
        expect(f.starts[1]?.message).not.toContain('CURRENT UI CONTEXT');
    });

    it('retains explicit attempt context after rejected start and retires it after acceptance', async () => {
        const f = await createStreamingFixture({ streaming: false });
        f.transport.appendAttemptContextUpdate(f.controlSessionId, 'EXPLICIT_ATTEMPT_CONTEXT_SENTINEL');
        f.rejectNextStart('provider unavailable', 'execution_run_busy');
        await expect(f.transport.sendTurn(f.controlSessionId, 'first')).rejects.toThrow('provider unavailable');
        await f.transport.sendTurn(f.controlSessionId, 'retry');
        await f.transport.sendTurn(f.controlSessionId, 'next');
        expect(f.starts[0]?.message).toContain('EXPLICIT_ATTEMPT_CONTEXT_SENTINEL');
        expect(f.starts[1]?.message).toContain('EXPLICIT_ATTEMPT_CONTEXT_SENTINEL');
        expect(f.starts[2]?.message).toBe('next');
    });

    it.each(['on_demand', 'off'] as const)('redacts queued automatic context when disclosure changes to %s before admission', async currentUiContextMode => {
        const f = await createStreamingFixture({ streaming: false });
        f.setPrivacy('automatic');
        f.transport.appendAttemptContextUpdate(f.controlSessionId, 'ORDINARY_CONTEXT_SENTINEL');
        const ui = await mountAutomaticUiContext();
        const revokedUpdate = ui.read();
        f.transport.appendAutomaticUiContextUpdate(f.controlSessionId, revokedUpdate);
        f.setPrivacy(currentUiContextMode);
        await f.transport.sendTurn(f.controlSessionId, 'hello');
        f.setPrivacy('automatic');
        await f.transport.sendTurn(f.controlSessionId, 'again');
        expect(f.starts[0]?.message).toContain('ORDINARY_CONTEXT_SENTINEL');
        expect(f.starts[0]?.message).not.toContain(revokedUpdate);
        expect(f.starts[1]?.message).toBe('again');
    });

    it('recovers an absent daemon Run without duplicating prepared context or requeueing deferred context', async () => {
        const f = await createStreamingFixture({ streaming: false, target: true });
        f.transport.appendAttemptContextUpdate(f.controlSessionId, 'RECOVERED_ATTEMPT_SENTINEL');
        await f.rpc.dispatch(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId: 'streaming-run' });
        expect(f.rpc.readRetainedRun()).toBeNull();
        const afterRetirement = f.rpc.requests.length;
        await expect(f.transport.sendTurn(f.controlSessionId, 'recover')).resolves.toEqual({ assistantText: 'assistant reply', actions: [] });
        const recoveryRequests = f.rpc.requests.slice(afterRetirement);
        const restartIndex = recoveryRequests.findIndex(request =>
            (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START
                || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1)
            && ExecutionRunEnsureOrStartRequestSchema.parse(request.input).start);
        expect(restartIndex).toBeGreaterThan(recoveryRequests.findIndex(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START));
        expect(restartIndex).toBeLessThan(recoveryRequests.map(request => request.method).lastIndexOf(SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START));
        expect(ExecutionRunEnsureOrStartRequestSchema.parse(recoveryRequests[restartIndex]?.input).start?.intent).toBe('voice_agent');
        expect(f.rpc.readRetainedRun()?.runId).toBe('streaming-run');
        await f.transport.sendTurn(f.controlSessionId, 'next');
        expect(f.starts[1]?.message).toBe(f.starts[0]?.message);
        expect(f.starts[1]?.message.match(/RECOVERED_ATTEMPT_SENTINEL/g)).toHaveLength(1);
        expect(f.starts[1]?.message.match(/THIS IS THE CURRENT TARGET SESSION/g)).toHaveLength(1);
        expect(f.starts[2]?.displayMessage).toBe('next');
        expect(f.starts[2]?.message).toContain('omit sessionId');
        expect(f.starts[2]?.message).not.toContain('RECOVERED_ATTEMPT_SENTINEL');
        expect(f.starts[2]?.message).not.toContain('THIS IS THE CURRENT TARGET SESSION');
        expect(f.transport.isActive(f.controlSessionId)).toBe(true);
    });
});
