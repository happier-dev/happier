import { afterAll } from 'vitest';
import { warmLocalVoiceEngineHarnessGraph } from './localVoiceEngine.testHarness';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { attachVoiceAgentActionEffectId } from '@/voice/agent/types';
import { RPC_ERROR_CODES, RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { withExecutionRunStartFailureDetails } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeActionReviewDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeResponseSchema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { buildSystemSessionMetadataV1 } from '@happier-dev/protocol/sessions/metadata/systemSessionV1';
import { VOICE_CONVERSATION_SYSTEM_SESSION_KEY } from '@/voice/persistence/voiceConversationSystemSessionLookup';
import { createDeferred, createSessionFixture, waitForTestEvent } from '@/dev/testkit';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { PartialOptions as ElevenLabsStartOptions } from '@elevenlabs/client';
import {
    getStorage, loadLocalVoiceEngineWithCompatState, registerLocalVoiceEngineHarnessHooks,
    machineRpcWithServerScope, localVoiceHomeId, localVoiceSpeechOutputBoundary, replaceLocalVoiceSessionHttpSeed,
    setLocalVoiceHttpResponder, localVoiceMetadataHttpObserver,
    waitForLocalVoiceBoundaryEvent,
    waitForLocalVoiceState,
    emitSpeechRecEvent, expoSpeechSpeak, localVoiceAgentRpc, localVoicePendingEnqueue, localVoiceSessionSend,
    sessionRpcWithServerScope, speechRecStart, speechRecStop,
} from './localVoiceEngine.testHarness';

// Only the external SDK carrier is held; generated provider activation,
// preparation, ownership and published runtime transitions remain real.
const elevenLabsSdk = vi.hoisted(() => ({ startSession: vi.fn<(options: ElevenLabsStartOptions) => Promise<unknown>>() }));
vi.mock('@elevenlabs/client', () => ({ Conversation: { startSession: elevenLabsSdk.startSession } }));
// The native provider installs its strategy on this third-party SDK entry
// before calling the held carrier; the actual provider strategy stays real.
vi.mock('@elevenlabs/client/internal', () => ({
    setSetupStrategy: vi.fn(), createConnection: vi.fn(), setupWebRTCSession: vi.fn(),
}));

let localVoiceEngine: Awaited<ReturnType<typeof loadLocalVoiceEngineWithCompatState>>;

function requireNativeVoiceSpawnReview() {
    const incumbent = machineRpcWithServerScope.getMockImplementation();
    if (!incumbent) throw new Error('Missing canonical machine Socket boundary');
    const createCarrier = vi.fn(incumbent);
    let reviewRequired = true;
    machineRpcWithServerScope.mockImplementation(async (request: MachineRequest) => {
        if (request.method !== RPC_METHODS.SESSION_SPAWN_NEW) return incumbent(request);
        if (reviewRequired) {
            reviewRequired = false;
            // The receiving daemon carries its policy review back before creating the carrier.
            const review = { actionArgs: request.payload, preview: { summary: 'Create the Voice conversation' } };
            return ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'action_interactive_review_required',
                error: 'action_interactive_review_required', details: {
                    review, reviewDigest: computeActionReviewDigestV1('session.spawn_new', review),
                } });
        }
        return createCarrier(request);
    });
    return createCarrier;
}

/**
 * End retires the carrier's runner; the daemon's presence then reports the
 * carrier inactive. An active carrier with a reachable Machine is reused
 * without Resume (c3344333283), so a Resume case starts from this projection.
 */
async function projectRetiredCarrier(sessionId: string | undefined): Promise<void> {
    const storage = await getStorage();
    const carrier = sessionId ? storage.getState().sessions[sessionId] : undefined;
    if (!carrier) throw new Error(`Expected Voice carrier ${sessionId}`);
    storage.getState().applySessions([{ ...carrier, active: false, updatedAt: Math.max(Date.now(), carrier.updatedAt + 1) }]);
}

async function getLocalConversationSnapshot() {
    const { getVoiceAdapterRegistry } = await import('@/voice/session/voiceAdapterRegistry');
    return getVoiceAdapterRegistry().get('local_conversation')?.getSnapshot();
}

async function configureAgentMode(): Promise<void> {
    const storage = await getStorage();
    const previousServerSeedIds = Object.keys(storage.getState().sessions);
    const config = readLocalConversationVoiceSettings(storage.getState().settings.voice);
    storage.__setState({
        settings: {
            ...storage.getState().settings,
            voice: {
                ...storage.getState().settings.voice,
                providerId: 'local_conversation',
                executionMachine: { mode: 'fixed', machineId: 'machine-1' },
                providers: {
                    ...storage.getState().settings.voice.providers,
                    local_conversation: { schemaVersion: 1, config: {
                        ...config,
                        conversationMode: 'agent',
                        agent: {
                            ...config.agent,
                            prewarmOnConnect: false,
                        },
                    } },
                },
            },
        },
        // Withhold the hidden carrier from the HTTP source so the real binding
        // owner must prepare it through canonical Session creation.
        sessions: { 'session-1': createSessionFixture({ id: 'session-1', serverId: localVoiceHomeId,
            active: true, presence: 'online', metadata: { machineId: 'machine-1', path: '/workspace/project', host: 'voice.test',
                flavor: 'claude', agentRuntimeCapabilitiesV1: { localControl: { supported: true } },
            } }) },
    });
    for (const id of [...previousServerSeedIds, 'session-1']) replaceLocalVoiceSessionHttpSeed(id);
}

/**
 * A synced Voice Home carrier the person continues. Its continuation recipe
 * carries no birth binding, so Start must commit this target's binding itself.
 */
async function seedRetainedVoiceHomeCarrier() {
    const storage = await getStorage();
    const config = readLocalConversationVoiceSettings(storage.getState().settings.voice);
    const carrier = createSessionFixture({ id: 'retained-voice-carrier', serverId: localVoiceHomeId,
        active: true, presence: 'online', metadata: {
            ...buildSystemSessionMetadataV1({ key: VOICE_CONVERSATION_SYSTEM_SESSION_KEY, hidden: true }),
            voiceConversationScopeV1: { v: 1, kind: 'voice_home' },
            machineId: 'machine-1', path: '/daemon/managed/carrier', host: 'voice.test', flavor: 'claude',
            permissionMode: config.agent.permissionIntent,
            agentRuntimeCapabilitiesV1: { localControl: { supported: true } },
        } });
    storage.__setState({ sessions: { ...storage.getState().sessions, [carrier.id]: carrier } });
    replaceLocalVoiceSessionHttpSeed(carrier.id);
    return { serverId: localVoiceHomeId, sessionId: carrier.id };
}

const isRunStart = (method: string) => method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START
    || method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1;

type MachineRequest = Readonly<{ method: string; payload: unknown; machineId: string; serverId: string }>;
function interceptVoiceSpawn(beforeReply: (request: MachineRequest) => Promise<void>) {
    const incumbent = machineRpcWithServerScope.getMockImplementation();
    if (!incumbent) throw new Error('Missing canonical machine Socket boundary');
    machineRpcWithServerScope.mockImplementation(async (request: MachineRequest) => {
        if (request.method === RPC_METHODS.SESSION_SPAWN_NEW) {
            SessionSpawnNewInputV2Schema.parse(request.payload);
            await beforeReply(request);
        }
        return incumbent(request);
    });
}

const restoreHarnessModuleLoader = await warmLocalVoiceEngineHarnessGraph();
afterAll(() => restoreHarnessModuleLoader());

describe('local voice engine local conversation binding', () => {
    registerLocalVoiceEngineHarnessHooks();

    beforeEach(async () => {
        localVoiceEngine = await loadLocalVoiceEngineWithCompatState();
    }, 180_000);

    it('uses the configured Voice Machine on Home Start when the last conversation belongs to another Machine on the same Account', async () => {
        await configureAgentMode();
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        const previousConversation = createSessionFixture({ id: 'previous-voice-conversation', serverId: localVoiceHomeId,
            active: true, meaningfulActivityAt: Date.now(), metadata: {
                ...buildSystemSessionMetadataV1({ key: VOICE_CONVERSATION_SYSTEM_SESSION_KEY, hidden: true }),
                machineId: 'previous-machine', path: '/previous/voice-home', host: 'previous.test', flavor: 'claude',
                permissionMode: config.agent.permissionIntent,
            } });
        storage.__setState({
            machines: { ...storage.getState().machines,
                'previous-machine': createAnsweredMachineFixture({ ...storage.getState().machines['machine-1'], id: 'previous-machine' }),
            },
            sessions: { ...storage.getState().sessions, [previousConversation.id]: previousConversation },
            settings: { ...storage.getState().settings, voice: { ...voice,
                providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: { ...config,
                    agent: { ...config.agent, rootSessionPolicy: 'continue' },
                } } },
            } },
        });
        replaceLocalVoiceSessionHttpSeed(previousConversation.id, createPlainSessionCurrentProjectionRecordFixture({
            id: previousConversation.id, active: true, metadataVersion: previousConversation.metadataVersion,
            metadata: previousConversation.metadata,
        }));
        const { resolveVoiceExecutionMachineSelectionFromState } = await import('@/voice/settings/executionMachine');
        expect(resolveVoiceExecutionMachineSelectionFromState(storage.getState())).toEqual({ kind: 'resolved', machineId: 'machine-1' });
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');
        try {
            let failure: unknown;
            await lifecycle.toggle(null).catch(error => { failure = error; });
            const catalogRequests = machineRpcWithServerScope.mock.calls.map(([request]) => request)
                .filter(request => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
            expect(catalogRequests.length).toBeGreaterThan(0);
            expect([...new Set(catalogRequests.map(request => request.machineId))]).toEqual(['machine-1']);
            const spawns = machineRpcWithServerScope.mock.calls.map(([request]) => request)
                .filter(request => request.method === RPC_METHODS.SESSION_SPAWN_NEW);
            expect(spawns).toHaveLength(1);
            expect(spawns[0]).toMatchObject({ machineId: 'machine-1', payload: { executionTarget: { machineId: 'machine-1' } } });
            expect(failure).toBeUndefined();
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
        } finally {
            await lifecycle.dispose();
        }
    }, 60_000);

    it('commits the continued carrier binding before its Run starts, so the first Send of a Home-qualified Agent text Start reaches the Run', async () => {
        await configureAgentMode();
        const carrier = await seedRetainedVoiceHomeCarrier();
        const target = { serverId: localVoiceHomeId, sessionId: 'session-1' };
        // The daemon's prompt preparation reads the carrier binding from the Home
        // when the Run starts; record which of the two reached the Home first.
        const order: string[] = [];
        localVoiceMetadataHttpObserver.mockImplementation(observation => {
            if (observation.method === 'PATCH' && observation.path === `/v2/sessions/${carrier.sessionId}` && observation.status === 200) {
                order.push('binding-committed');
            }
        });
        const incumbent = sessionRpcWithServerScope.getMockImplementation();
        if (!incumbent) throw new Error('Missing canonical Session RPC boundary');
        sessionRpcWithServerScope.mockImplementation(request => {
            if (isRunStart(request.method)) order.push('run-start');
            return incumbent(request);
        });
        const runStarted = waitForLocalVoiceBoundaryEvent('agent-start');

        await localVoiceEngine.toggleLocalVoiceTurn('session-1', undefined, target,
            { kind: 'continue', conversationSessionAddress: carrier });
        await runStarted;

        const runStartIndex = order.indexOf('run-start');
        expect(runStartIndex).toBeGreaterThan(0);
        expect(order.slice(0, runStartIndex)).toContain('binding-committed');
        const storage = await getStorage();
        const { readSessionOwnerMetadataView } = await import('@/sync/domains/session/readSessionOwnerMetadataView');
        expect(readSessionOwnerMetadataView(storage.getState().sessions[carrier.sessionId])?.voiceConversationBindingV1).toMatchObject({
            adapterId: 'local_conversation', controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            targetSessionId: target.sessionId, targetServerId: target.serverId,
        });
        // The first Send resolves the same binding rather than voice_session_binding_required.
        const { ensureDefaultLocalVoiceQaBinding } = await import('@/voice/qa/ensureDefaultLocalVoiceQaBinding');
        expect(await ensureDefaultLocalVoiceQaBinding({ controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            requestedTargetSessionAddress: target })).toMatchObject({
            conversationSessionId: carrier.sessionId, targetSessionAddress: target,
        });
        await expect(localVoiceEngine.sendLocalVoiceAgentTextTurn(VOICE_AGENT_GLOBAL_SESSION_ID, 'File the Session'))
            .resolves.toBeUndefined();
        expect(localVoiceAgentRpc.readRetainedRun()).toMatchObject({ status: 'running' });
    }, 60_000);

    it('refuses a Home-qualified Agent text Start before any Run when the continued carrier binding cannot be committed', async () => {
        await configureAgentMode();
        const carrier = await seedRetainedVoiceHomeCarrier();
        const target = { serverId: localVoiceHomeId, sessionId: 'session-1' };
        let rejectedBindingWrites = 0;
        setLocalVoiceHttpResponder(request => {
            if (request.method !== 'PATCH' || request.path !== `/v2/sessions/${carrier.sessionId}` || rejectedBindingWrites > 0) return undefined;
            rejectedBindingWrites += 1;
            return Response.json({ error: 'Failed to update session' }, { status: 500 });
        });
        try {
            await expect(localVoiceEngine.toggleLocalVoiceTurn('session-1', undefined, target,
                { kind: 'continue', conversationSessionAddress: carrier })).rejects.toMatchObject({ status: 500 });
            expect(rejectedBindingWrites).toBe(1);
            // A Run started now would prepare its prompt without the binding (voice_target_binding_missing).
            expect(localVoiceAgentRpc.requests.filter(request => isRunStart(request.method))).toEqual([]);
            expect(localVoiceAgentRpc.readRetainedRun()).toBeNull();
        } finally {
            setLocalVoiceHttpResponder(null);
        }
    }, 60_000);

    it('resolves agent-mode device speech through the hidden global control session despite an offline speech Machine', async () => {
        await configureAgentMode();
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: { ...voice,
            executionMachine: { mode: 'fixed', machineId: 'speech-offline' },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: { ...config,
                stt: { ...config.stt, provider: 'device' },
                tts: { ...config.tts, provider: 'device' },
            } } },
        } } });

        await localVoiceEngine.toggleLocalVoiceTurn('session-1');

        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        await waitForTestEvent(voiceSessionBindingStore.subscribe,
            () => voiceSessionBindingStore.getState().getByControlSessionId(VOICE_AGENT_GLOBAL_SESSION_ID),
            binding => binding?.conversationSessionId === 'voice-home-session');
        expect(voiceSessionBindingStore.getState().getByControlSessionId(VOICE_AGENT_GLOBAL_SESSION_ID)).toMatchObject({
                adapterId: 'local_conversation',
                controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
                conversationSessionId: 'voice-home-session',
                targetSessionAddress: { serverId: localVoiceHomeId, sessionId: 'session-1' },
        });
    }, 60_000);

    it.each(['', 'voice_tts_provider_unavailable'])('keeps a generated greeting speech failure typed through the real Local Voice start (%j)', async reason => {
        await configureAgentMode();
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: { ...voice,
            welcome: { ...voice.welcome, enabled: true, mode: 'immediate' },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: { ...config,
                stt: { ...config.stt, provider: 'happier.voice.openai-compat/stt' },
                tts: { ...config.tts, provider: 'device', autoSpeakReplies: true },
            } } },
        } } });
        // Expo Speech is the external boundary; generation, speech ownership,
        // capture cleanup and lifecycle projection remain real.
        expoSpeechSpeak.mockImplementationOnce((_text, options) => options.onError?.(new Error(reason)));
        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        await localVoiceEngine.toggleLocalVoiceTurn(VOICE_AGENT_GLOBAL_SESSION_ID);
        await waitForLocalVoiceState(state => Boolean(state.error));
        expect(expoSpeechSpeak.mock.calls[0]?.[0]).toBe('Welcome!');
        expect(voiceConversationRuntimeMachine.getSnapshot()).toMatchObject({
            state: 'disconnected', error: {
                kind: 'tts_failed', reason: reason || 'tts_failed', phase: 'turn',
                recoveryAction: 'retry', retryPolicy: 'user_action',
            },
        });
        expect(localVoiceSpeechOutputBoundary.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);
        expect(localVoiceAgentRpc.readRetainedRun()).toMatchObject({ status: 'running' });
    }, 60_000);

    it('keeps the lifecycle, working binding and permission delivery on the Session opened by Voice', async () => {
        await configureAgentMode();
        const state = await getStorage();
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { setPrimaryActionSessionId } = await import('@/voice/tools/actionImpl/sessionTargets');
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        const { resolveEffectiveVoiceTargetState } = await import('@/voice/context/resolveEffectiveVoiceTargetState');
        const { useVoiceTargetStore } = await import('@/voice/runtime/voiceTargetStore');
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');
        const first = { serverId: localVoiceHomeId, sessionId: 'session-1' };
        const second = { serverId: localVoiceHomeId, sessionId: 'session-2' };
        try {
            await lifecycle.toggle(first);
            setVoiceSessionSnapshot(lifecycle.getSnapshot());
            state.__setState({ sessions: { ...state.getState().sessions,
                [second.sessionId]: createSessionFixture({ id: second.sessionId, serverId: second.serverId,
                    active: true, presence: 'online', metadata: { machineId: 'machine-1', path: '/second', host: 'voice.test' } }),
            } });
            expect(await setPrimaryActionSessionId({ ...second, updateLastFocused: true })).toMatchObject({ ok: true });
            expect(voiceSessionBindingStore.getState().getByControlSessionId(VOICE_AGENT_GLOBAL_SESSION_ID)?.targetSessionAddress).toEqual(second);
            expect(lifecycle.getAttemptTargetSessionAddress()).toEqual(second);
            // A stale focus projection cannot make two Sessions the current permission target.
            useVoiceTargetStore.getState().setPrimaryActionSessionAddress(first);
            expect(resolveEffectiveVoiceTargetState(first).primaryActionSessionAddress).toEqual(second);
            expect(resolveEffectiveVoiceTargetState(second).primaryActionSessionAddress).toEqual(second);
        } finally {
            await lifecycle.dispose();
        }
    });

    async function startOnUnseededSession(input: Readonly<{ access?: Parameters<typeof createSessionFixture>[0];
        ownerPart?: ReturnType<typeof createSessionFixture>['ownerMetadataView']; agent?: Readonly<Record<string, unknown>>;
        machines?: Record<string, ReturnType<typeof createAnsweredMachineFixture>> }>) {
        await configureAgentMode();
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({
            machines: input.machines ?? { ...storage.getState().machines,
                'machine-colleague': createAnsweredMachineFixture({ id: 'machine-colleague', isShared: true, createdAt: Date.now() }) },
            settings: { ...storage.getState().settings, voice: { ...voice, executionMachine: { mode: 'auto', machineId: null },
                providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: { ...config,
                    agent: { ...config.agent, ...input.agent } } } } } },
        });
        const listed = createSessionFixture({ id: 'session-new', serverId: localVoiceHomeId, active: true, presence: 'online',
            metadataLayoutVersion: 1, metadata: { path: '', host: '' }, ownerMetadataView: null, ...input.access });
        storage.getState().applySessions([listed]);
        replaceLocalVoiceSessionHttpSeed('session-new', SessionCurrentProjectionRecordV1Schema.parse(
            createPlainSessionByIdResponseFixture({ ...listed, ownerMetadataView: input.ownerPart ?? null }).session));
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');
        let failure: unknown;
        await lifecycle.toggle({ serverId: localVoiceHomeId, sessionId: 'session-new' }).catch(error => { failure = error; });
        const spawns = machineRpcWithServerScope.mock.calls.map(([request]) => request)
            .filter(request => request.method === RPC_METHODS.SESSION_SPAWN_NEW);
        return { lifecycle, failure, spawns };
    }

    // The Home gives the owner part, with computer, folder and Agent, to the Session's owner only.
    const colleaguesSession = { accessLevel: 'edit', canApprovePermissions: false } as const;

    it.each([
        ['the Agent of the Session', { agentSource: 'session' }],
        ['a chosen Agent', { agentSource: 'agent', agentId: 'claude' }],
    ] as const)('talks about a Session a colleague shared, from the person’s own computer, with %s', async (_choice, agent) => {
        const { lifecycle, failure, spawns } = await startOnUnseededSession({ access: colleaguesSession, agent });
        try {
            expect(failure).toBeUndefined();
            expect(spawns).toEqual([expect.objectContaining({ machineId: 'machine-1',
                payload: expect.objectContaining({ directory: { kind: 'managed' } }) })]);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
            // Voice still knows which Session the person means.
            expect(lifecycle.getAttemptTargetSessionAddress()).toEqual({ serverId: localVoiceHomeId, sessionId: 'session-new' });
            await localVoiceEngine.sendLocalVoiceAgentTextTurn(VOICE_AGENT_GLOBAL_SESSION_ID, 'What is this about?');
            expect(localVoiceAgentRpc.readRetainedRun()).toMatchObject({ status: 'running' });
        } finally {
            await lifecycle.dispose();
        }
    }, 60_000);

    it('asks for a computer when the person has none of their own for a Session a colleague shared', async () => {
        const { lifecycle, failure, spawns } = await startOnUnseededSession({ access: colleaguesSession, machines: {
            'machine-colleague': createAnsweredMachineFixture({ id: 'machine-colleague', isShared: true }) } });
        try {
            expect(failure).toMatchObject({ code: 'VOICE_CONVERSATION_TARGET_MISSING' });
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'error',
                errorCode: 'execution_machine_unavailable', errorRecoveryAction: 'select_execution_machine' });
            expect(spawns).toEqual([]);
        } finally {
            await lifecycle.dispose();
        }
    }, 60_000);

    it('keeps running in the folder of the person’s own Session whose owner part is only not loaded yet', async () => {
        const { lifecycle, failure, spawns } = await startOnUnseededSession({
            ownerPart: { machineId: 'machine-1', path: '/workspace/project', host: 'voice.test', flavor: 'claude' },
            agent: { agentSource: 'agent', agentId: 'claude' } });
        try {
            expect(failure).toBeUndefined();
            expect(spawns).toEqual([expect.objectContaining({ machineId: 'machine-1',
                payload: expect.objectContaining({ directory: { kind: 'path', path: '/workspace/project' } }) })]);
        } finally {
            await lifecycle.dispose();
        }
    }, 60_000);

    it.each([
        ['stopped', { active: false, presence: 1 }],
        ['no longer answering', { active: true, presence: 1 }],
    ] as const)('starts on a Session whose Agent is %s, and the first request is sent to that Session', async (_state, runtime) => {
        const { lifecycle, failure, spawns } = await startOnUnseededSession({ access: runtime,
            ownerPart: { machineId: 'machine-1', path: '/workspace/project', host: 'voice.test', flavor: 'claude' },
            agent: { agentSource: 'agent', agentId: 'claude' } });
        try {
            expect(failure).toBeUndefined();
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
            expect(lifecycle.getAttemptTargetSessionAddress()).toEqual({ serverId: localVoiceHomeId, sessionId: 'session-new' });
            // Voice's own conversation starts; the person's Session does not until a request reaches it.
            expect(spawns).toHaveLength(1);
            expect(machineRpcWithServerScope.mock.calls.map(([request]) => request.method)).not.toContain(RPC_METHODS.SPAWN_HAPPY_SESSION);
            const incumbent = sessionRpcWithServerScope.getMockImplementation()!;
            let asked = false;
            sessionRpcWithServerScope.mockImplementation(async request => {
                if (request.method !== SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ || asked) return incumbent(request);
                asked = true;
                return { streamId: 'stream-1', nextCursor: 1, done: true, events: [{ t: 'done', assistantText: '', actions: [
                    attachVoiceAgentActionEffectId({ t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Run the checks.', reply: 'none' } }, 'first-request'),
                ] }] };
            });
            await localVoiceEngine.sendLocalVoiceAgentTextTurn(VOICE_AGENT_GLOBAL_SESSION_ID, 'Run the checks.');
            expect(localVoiceSessionSend.mock.calls).toEqual([[expect.objectContaining({ sessionId: 'session-new', message: 'Run the checks.' })]]);
        } finally {
            await lifecycle.dispose();
        }
    }, 60_000);

    it.each(['stt', 'tts'] as const)('explains an offline daemon %s Machine on Home Start before preparing a carrier on the online root Machine', async (surface) => {
        await configureAgentMode();
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({
            machines: { ...storage.getState().machines,
                'speech-offline': createAnsweredMachineFixture({ id: 'speech-offline', active: false, activeAt: 1 }),
            },
            settings: { ...storage.getState().settings, voice: { ...voice,
                executionMachine: { mode: 'fixed', machineId: 'speech-offline' },
                providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: { ...config,
                    stt: { ...config.stt, provider: surface === 'stt' ? 'local_neural' : 'device', localNeural: {
                        ...config.stt.localNeural, execution: 'daemon',
                    } },
                    tts: { ...config.tts, provider: surface === 'tts' ? 'local_neural' : 'device',
                        autoSpeakReplies: true, localNeural: { ...config.tts.localNeural, execution: 'daemon' } },
                } } },
            } },
        });
        const { resolveVoiceExecutionMachineSelectionFromState } = await import('@/voice/settings/executionMachine');
        expect(resolveVoiceExecutionMachineSelectionFromState(storage.getState())).toEqual({
            kind: 'selected_unreachable', machineId: 'speech-offline',
        });
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { resolveVoiceMachineErrorTranslationKey } = await import('@/voice/runtime/machine/voiceMachineErrorCopy');
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');
        let failure: unknown;
        try {
            await lifecycle.toggle(null).catch(error => { failure = error; });

            const snapshot = lifecycle.getSnapshot();
            expect(snapshot).toMatchObject({
                status: 'error', canStop: false,
                errorCode: 'execution_machine_unavailable', errorRecoveryAction: 'select_execution_machine',
            });
            expect(resolveVoiceMachineErrorTranslationKey('execution_machine_unavailable', snapshot.errorMessage ?? undefined))
                .toBe('voice.readiness.execution_machine_incompatible');
            expect(failure).toMatchObject({ code: 'VOICE_AGENT_TARGET_MACHINE_OFFLINE' });
            expect(machineRpcWithServerScope.mock.calls.filter(([request]) => request.method === RPC_METHODS.SESSION_SPAWN_NEW)).toEqual([]);
            expect(localVoiceSpeechOutputBoundary.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);
        } finally {
            await lifecycle.dispose();
        }
    }, 60_000);

    it('settles Global Start with a typed machine refusal without a timer when device speech has no Agent machine', async () => {
        await configureAgentMode();
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: { ...voice,
            executionMachine: { mode: 'fixed', machineId: null },
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: { ...config,
                stt: { ...config.stt, provider: 'device' }, tts: { ...config.tts, provider: 'device' },
            } } },
        } } });
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');
        const scheduled = vi.spyOn(globalThis, 'setTimeout');
        let failure: unknown;
        try {
            await lifecycle.toggle(null).catch(error => { failure = error; });
            expect(lifecycle.getSnapshot()).toMatchObject({
                status: 'error', canStop: false,
                errorCode: 'execution_machine_unavailable', errorRecoveryAction: 'select_execution_machine',
            });
            expect(failure).toMatchObject({ code: 'VOICE_CONVERSATION_TARGET_MISSING' });
            expect(scheduled.mock.calls.filter(([, delay]) => delay === 100)).toHaveLength(0);
            expect(machineRpcWithServerScope.mock.calls.filter(([request]) => request.method === RPC_METHODS.SESSION_SPAWN_NEW)).toEqual([]);
            expect(localVoiceSpeechOutputBoundary.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);
        } finally {
            scheduled.mockRestore();
            await lifecycle.dispose();
        }
    }, 60_000);

    it('publishes connecting for a targetless lifecycle start and admits its host-owned Voice Home creation', async () => {
        await configureAgentMode();
        const storage = await getStorage();
        storage.__setState({ settings: { ...storage.getState().settings,
            actionsSettingsV1: { v: 1, actions: {
                'session.spawn_new': { approvalRequiredSurfaces: ['voice'] },
            } },
        } });
        let resolveBinding!: () => void;
        interceptVoiceSpawn(async () => {
            await new Promise<void>((resolve) => {
                resolveBinding = resolve;
            });
        });

        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');
        const start = lifecycle.toggle(null);
        await Promise.race([start, waitForLocalVoiceBoundaryEvent(`rpc:${RPC_METHODS.SESSION_SPAWN_NEW}`)]);
        expect(resolveBinding).toBeTypeOf('function');
        const preparingSnapshot = await getLocalConversationSnapshot();
        resolveBinding();
        await start;

        expect(preparingSnapshot).toMatchObject({
            adapterId: 'local_conversation',
            sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            status: 'connecting',
            canStop: true,
        });
        expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
        await lifecycle.dispose();
    }, 60_000);

    it('starts Home Voice in a managed directory after its native UI confirmation without an approval Artifact', async () => {
        await configureAgentMode();
        const storage = await getStorage();
        storage.__setState({ settings: { ...storage.getState().settings,
            actionsSettingsV1: { v: 1, actions: {
                'session.spawn_new': { approvalRequiredSurfaces: ['ui'] },
            } },
        } });
        const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        setLocalVoiceHttpResponder(request => artifacts.handle(request.path, {
            method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        }) ?? undefined);
        const createCarrier = requireNativeVoiceSpawnReview();
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { Modal } = await import('@/modal');
        const shown = createDeferred<Parameters<Parameters<typeof Modal.registerProvider>[0]['showModal']>[0]>();
        const unregister = Modal.registerProvider({
            showModal: config => { shown.resolve(config); return 'home-carrier-confirmation'; },
            hideModal: () => {}, hideAllModals: () => {}, updateCustomModalProps: () => {},
        });
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');
        try {
            const starting = lifecycle.toggle(null);
            const confirmation = await Promise.race([shown.promise, starting.then(() => {
                throw new Error('Start settled without its native UI confirmation');
            })]);
            expect(confirmation.type).toBe('custom');
            expect(artifacts.list()).toEqual([]);
            expect(createCarrier).not.toHaveBeenCalled();
            if (confirmation.type !== 'custom' || !confirmation.props) throw new Error('Expected the receiving daemon review');
            confirmation.props.onAnswer(true);
            await starting;
            expect(lifecycle.getSnapshot()).toMatchObject({
                status: 'connected', mode: 'listening', canStop: true,
            });
            expect(lifecycle.getSnapshot().errorCode).toBeUndefined();
            expect(artifacts.list()).toEqual([]);
            expect(createCarrier.mock.calls)
                .toEqual([[expect.objectContaining({ machineId: 'machine-1', serverId: localVoiceHomeId,
                    payload: expect.objectContaining({ directory: { kind: 'managed' } }),
                })]]);
        } finally {
            await lifecycle.dispose();
            unregister();
        }
    }, 60_000);

    it('keeps the carrier native confirmation visible during Start and stops preparation when declined', async () => {
        await configureAgentMode();
        const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        setLocalVoiceHttpResponder(request => artifacts.handle(request.path, {
            method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        }) ?? undefined);
        const createCarrier = requireNativeVoiceSpawnReview();
        const { Modal } = await import('@/modal');
        const shown = createDeferred<Parameters<Parameters<typeof Modal.registerProvider>[0]['showModal']>[0]>();
        // Present through the real Modal owner, replacing only its mounted host.
        const unregister = Modal.registerProvider({
            showModal: config => { shown.resolve(config); return 'carrier-review'; },
            hideModal: () => {}, hideAllModals: () => {}, updateCustomModalProps: () => {},
        });
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { setVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');
        setVoiceSessionLifecycleController(lifecycle);
        const starting = lifecycle.toggle({ serverId: localVoiceHomeId, sessionId: 'session-1' });
        try {
            const confirmation = await Promise.race([shown.promise, starting.then(() => {
                throw new Error('Start settled without showing its native UI confirmation');
            })]);
            expect(confirmation.type).toBe('custom');
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connecting', canStop: true });
            expect(lifecycle.getSnapshot().errorCode).toBeUndefined();
            // 02102e614e: present-user product confirmation has no agent approval Artifact.
            expect(artifacts.list()).toEqual([]);
            expect(createCarrier).not.toHaveBeenCalled();
            if (confirmation.type !== 'custom' || !confirmation.props) throw new Error('Expected the receiving daemon review');
            confirmation.props.onAnswer(false);
            await starting;
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', canStop: false });
            expect(lifecycle.getSnapshot().errorCode).toBeUndefined();
            expect(createCarrier).not.toHaveBeenCalled();
        } finally {
            await lifecycle.dispose();
            setVoiceSessionLifecycleController(null);
            unregister();
        }
    }, 60_000);

    it.each([false, true])('answers or diagnoses the first spoken turn after End and Continue on the retained carrier (enqueue failure=%s)', async (enqueueFails) => {
        await configureAgentMode();
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: { ...voice,
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: { ...config,
                handsFree: { ...config.handsFree, enabled: false },
                stt: { ...config.stt, provider: 'device' },
                tts: { ...config.tts, provider: 'device', autoSpeakReplies: true },
            } } },
        } } });
        speechRecStart.mockImplementation(() => emitSpeechRecEvent('audiostart'));
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        expoSpeechSpeak.mockImplementation((_text, options) => { options.onStart?.(); options.onDone?.(); });
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        const { voiceAgentSessions } = await import('@/voice/agent/voiceAgentSessions');
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');
        const target = { serverId: localVoiceHomeId, sessionId: 'session-1' };
        const admissions = () => sessionRpcWithServerScope.mock.calls.filter(([request]) =>
            request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START
            || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1);
        const streams = () => sessionRpcWithServerScope.mock.calls.filter(([request]) =>
            request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START
            || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START_V2);
        try {
            await lifecycle.toggle(target);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
            const binding = voiceSessionBindingStore.getState().getByControlSessionId(VOICE_AGENT_GLOBAL_SESSION_ID);
            expect(binding?.conversationSessionId).toBe('voice-home-session');
            emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'Say number three', confidence: 0.9 }] });
            await lifecycle.commitInput(VOICE_AGENT_GLOBAL_SESSION_ID);
            expect(expoSpeechSpeak.mock.calls.map(([text]) => text)).toContain('Daemon reply');
            expect(admissions()).toHaveLength(1);
            expect(streams()).toHaveLength(1);
            await lifecycle.stop(VOICE_AGENT_GLOBAL_SESSION_ID);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', canStop: false });
            expect(voiceAgentSessions.isActive(VOICE_AGENT_GLOBAL_SESSION_ID)).toBe(false);
            expect(localVoiceAgentRpc.readRetainedRun()).toBeNull();
            await projectRetiredCarrier(binding?.conversationSessionId);
            const continuedStart = waitForLocalVoiceBoundaryEvent('agent-start', 2);
            await lifecycle.toggle(target);
            await continuedStart;
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
            const speechBeforeContinue = expoSpeechSpeak.mock.calls.length;
            if (enqueueFails) {
                // RUN112's public HTTP response, without its private database diagnostics.
                setLocalVoiceHttpResponder(request => {
                    if (request.method === 'POST' && request.path === '/v2/sessions/voice-home-session/pending') {
                        return Response.json({ error: 'transaction-unavailable', retryAfterMs: 1000,
                            correlationId: 'PRIVATE_CORRELATION_ID' }, { status: 503 });
                    }
                    return undefined;
                });
            }
            emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript: 'Say number four', confidence: 0.9 }] });
            const continuedTurn = lifecycle.commitInput(VOICE_AGENT_GLOBAL_SESSION_ID);
            if (enqueueFails) {
                // False names native/provider dispatch, never the HTTP persistence outcome.
                await expect(continuedTurn).rejects.toMatchObject({ code: 'voice_turn_pending', effectAttempted: false,
                    failureCause: { phase: 'voice.pending.enqueue', errorClass: 'Error', errorCode: null, httpStatus: 503 } });
                expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', errorMessage: 'voice_turn_pending',
                    errorEffectAttempted: false, errorFailureCause: { phase: 'voice.pending.enqueue', errorClass: 'Error',
                        errorCode: null, httpStatus: 503 } });
                expect(streams()).toHaveLength(1);
                const { loadPendingOutboxForSession } = await import('@/sync/domains/state/pendingOutboxPersistence');
                const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
                const scope = captureActiveServerAccountScopeLifetime()?.scope;
                if (!scope) throw new Error('Expected continued Voice Account scope');
                expect(await loadPendingOutboxForSession('voice-home-session', scope)).toHaveLength(1);
                expect(admissions()).toHaveLength(2);
                expect(expoSpeechSpeak.mock.calls).toHaveLength(speechBeforeContinue);
                expect(JSON.stringify(lifecycle.getSnapshot())).not.toContain('PRIVATE_CORRELATION_ID');
                expect(voiceSessionBindingStore.getState().getByControlSessionId(VOICE_AGENT_GLOBAL_SESSION_ID)).toEqual(binding);
                return;
            }
            await continuedTurn;
            expect(localVoicePendingEnqueue.mock.calls.map(([request]) => request.sessionId))
                .toEqual(['voice-home-session', 'voice-home-session']);
            expect(streams()).toHaveLength(2);
            expect(streams()[1]?.[0]).toMatchObject({ sessionId: binding?.conversationSessionId,
                payload: { runId: localVoiceAgentRpc.readRetainedRun()?.runId, message: expect.stringContaining('Say number four') } });
            expect(expoSpeechSpeak.mock.calls.slice(speechBeforeContinue).map(([text]) => text)).toContain('Daemon reply');
            expect(admissions()).toHaveLength(2);
            expect(localVoiceAgentRpc.readRetainedRun()?.status).toBe('running');
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
            expect(voiceSessionBindingStore.getState().getByControlSessionId(VOICE_AGENT_GLOBAL_SESSION_ID))
                .toEqual(binding);
            expect(machineRpcWithServerScope.mock.calls.filter(([request]) => request.method === RPC_METHODS.SESSION_SPAWN_NEW))
                .toHaveLength(1);
            expect(machineRpcWithServerScope.mock.calls.filter(([request]) => request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE
                || request.method === RPC_METHODS.SPAWN_HAPPY_SESSION))
                .toEqual([expect.arrayContaining([expect.objectContaining({ payload: expect.objectContaining({
                    type: 'resume-session', sessionId: binding?.conversationSessionId,
                }) })])]);
            expect(localVoiceSpeechOutputBoundary.getAudioSessionCoordinator().getSnapshot().leaseCount).toBeGreaterThan(0);
        } finally {
            setLocalVoiceHttpResponder(null);
            await lifecycle.dispose();
        }
    }, 60_000);

    it('answers the first words after the computer restarted during a call and the person pressed Retry', async () => {
        await configureAgentMode();
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: { ...voice,
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: { ...config,
                handsFree: { ...config.handsFree, enabled: false },
                stt: { ...config.stt, provider: 'device' },
                tts: { ...config.tts, provider: 'device', autoSpeakReplies: true },
            } } },
        } } });
        speechRecStart.mockImplementation(() => emitSpeechRecEvent('audiostart'));
        speechRecStop.mockImplementation(() => emitSpeechRecEvent('end'));
        expoSpeechSpeak.mockImplementation((_text, options) => { options.onStart?.(); options.onDone?.(); });
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');
        const target = { serverId: localVoiceHomeId, sessionId: 'session-1' };
        const say = (transcript: string) => {
            emitSpeechRecEvent('result', { isFinal: true, results: [{ transcript, confidence: 0.9 }] });
            return lifecycle.commitInput(VOICE_AGENT_GLOBAL_SESSION_ID);
        };
        let computer: 'serving' | 'away' | 'restarted' = 'serving';
        let lostRun: ReturnType<typeof localVoiceAgentRpc.readRetainedRun> = null;
        const accepted: string[] = [];
        // The computer's own answers: silence while it is away, then a process that knows the old Run only as ended.
        sessionRpcWithServerScope.mockImplementation(async ({ method, payload }) => {
            if (computer === 'away') throw createRpcCallError({ error: 'socket has been disconnected', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN });
            const fields = payload && typeof payload === 'object' ? payload : {};
            const runId = 'runId' in fields ? fields.runId : undefined;
            if (isRunStart(method) && !runId) lostRun = null;
            if (lostRun && runId === lostRun.runId) {
                return method === SESSION_RPC_METHODS.EXECUTION_RUN_GET ? { run: lostRun }
                    : { ok: false, error: 'Not running', errorCode: 'execution_run_not_allowed' };
            }
            if ('message' in fields && typeof fields.message === 'string' && fields.message) accepted.push(fields.message);
            return await localVoiceAgentRpc.dispatch(method, payload);
        });
        try {
            await lifecycle.toggle(target);
            await say('Before the restart');
            expect(accepted).toHaveLength(1);

            computer = 'away';
            await say('Lost with the computer').catch(() => undefined);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'disconnected', errorRecoveryAction: 'retry' });

            const running = localVoiceAgentRpc.readRetainedRun()!;
            await localVoiceAgentRpc.dispatch(SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId: running.runId });
            lostRun = { ...running, status: 'failed', finishedAtMs: 2 };
            computer = 'restarted';
            await lifecycle.toggle(target);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });

            const spokenBefore = expoSpeechSpeak.mock.calls.length;
            await say('After the restart');
            expect(accepted.filter(message => message.includes('After the restart'))).toHaveLength(1);
            expect(expoSpeechSpeak.mock.calls.slice(spokenBefore).map(([text]) => text)).toEqual(['Daemon reply']);
            expect(localVoicePendingEnqueue.mock.calls.filter(([request]) => JSON.stringify(request).includes('After the restart')))
                .toHaveLength(1);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
        } finally {
            computer = 'restarted';
            await lifecycle.dispose();
        }
    }, 60_000);

    it('keeps the typed resume failure when a same-target restart loses its RPC outcome', async () => {
        await configureAgentMode();
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');
        const target = { serverId: localVoiceHomeId, sessionId: 'session-1' };
        const incumbent = machineRpcWithServerScope.getMockImplementation();
        if (!incumbent) throw new Error('Missing canonical machine Socket boundary');
        try {
            await lifecycle.toggle(target);
            await lifecycle.stop(VOICE_AGENT_GLOBAL_SESSION_ID);
            await projectRetiredCarrier('voice-home-session');
            machineRpcWithServerScope.mockImplementation(async (request: MachineRequest) => {
                if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE
                    || request.method === RPC_METHODS.SPAWN_HAPPY_SESSION) {
                    throw createRpcCallError({ error: 'Private transport detail at /Users/private/repository',
                        errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN });
                }
                return incumbent(request);
            });

            await expect(lifecycle.toggle(target)).rejects.toMatchObject({ code: RPC_ERROR_CODES.OUTCOME_UNKNOWN });
            expect(lifecycle.getSnapshot()).toMatchObject({
                status: 'disconnected', canStop: false, errorCode: 'provider_error',
                errorMessage: RPC_ERROR_CODES.OUTCOME_UNKNOWN, errorRecoveryAction: 'retry',
            });
            expect(machineRpcWithServerScope.mock.calls.filter(([request]) => request.method === RPC_METHODS.SESSION_SPAWN_NEW))
                .toHaveLength(1);
            expect(localVoiceSpeechOutputBoundary.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);
            expect(JSON.stringify(lifecycle.getSnapshot())).not.toContain('/Users/private');
        } finally {
            machineRpcWithServerScope.mockImplementation(incumbent);
            await lifecycle.dispose();
        }
    }, 60_000);

    it.each([
        { scope: 'global', fromHistory: false, unreachable: false },
        { scope: 'scoped', fromHistory: false, unreachable: false },
        { scope: 'global', fromHistory: true, unreachable: false },
        { scope: 'scoped', fromHistory: true, unreachable: false },
        { scope: 'global', fromHistory: false, unreachable: true },
    ] as const)('R43 archived $scope Start (History: $fromHistory; unreachable: $unreachable) waits for a serviceable carrier', async ({ scope, fromHistory, unreachable }) => {
        await configureAgentMode();
        const storage = await getStorage();
        const voice = storage.getState().settings.voice;
        const config = readLocalConversationVoiceSettings(voice);
        storage.__setState({ settings: { ...storage.getState().settings, voice: { ...voice,
            providers: { ...voice.providers, local_conversation: { schemaVersion: 1, config: { ...config,
                agent: { ...config.agent, stayInVoiceHome: false },
            } } },
        } } });
        const incumbent = machineRpcWithServerScope.getMockImplementation();
        if (!incumbent) throw new Error('Missing canonical machine Socket boundary');
        const { readVoiceSessionOwnerMetadataFromState } = await import('@/voice/shared/readVoiceSessionOwnerMetadata');
        const { readSessionOwnerMetadataView } = await import('@/sync/domains/session/readSessionOwnerMetadataView');
        const seedArchive = (sessionId: string, archivedAt: number | null) => {
            const session = storage.getState().sessions[sessionId]!;
            // The Home row stores the carrier's own owner metadata. Since e67375bfdb1
            // the carrier is born with it, and the Voice read also merges server-derived
            // list facts that are never owner input.
            replaceLocalVoiceSessionHttpSeed(sessionId, createPlainSessionCurrentProjectionRecordFixture({
                id: sessionId, active: false, archivedAt, metadataVersion: session.metadataVersion,
                metadata: readSessionOwnerMetadataView(session),
            }));
        };
        const resumeReady = createDeferred<void>();
        const resumeEntered = createDeferred<void>();
        let holdResume = false;
        machineRpcWithServerScope.mockImplementation(async (request: MachineRequest) => {
            if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION || request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
                const payload = request.payload as { sessionId: string };
                if (storage.getState().sessions[payload.sessionId]?.archivedAt != null) {
                    return { type: 'error', errorCode: 'target_unavailable', errorMessage: 'target_unavailable' };
                }
                if (holdResume) {
                    resumeEntered.resolve();
                    await resumeReady.promise;
                    if (unreachable) throw createRpcCallError({ error: 'transport unavailable', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE });
                }
            }
            if (request.method !== RPC_METHODS.SESSION_SPAWN_NEW) return incumbent(request);
            const rejoining = storage.getState().sessions['voice-home-session']?.archivedAt != null;
            const result = SessionSpawnNewResultV1Schema.parse(await incumbent(request));
            if (result.type !== 'success' || !rejoining) return result;
            // The real creation service authenticates the recipe then restores
            // the same tag-owned Session. Its process/HTTP boundary is substituted here.
            const session = storage.getState().sessions[result.sessionId]!;
            storage.__setState({ sessions: { ...storage.getState().sessions,
                [session.id]: { ...session, archivedAt: null, active: false },
            } });
            seedArchive(session.id, null);
            return { ...result, disposition: 'rejoined' };
        });
        setLocalVoiceHttpResponder(request => request.path.endsWith('/unarchive')
            ? Response.json({ success: true, archivedAt: null })
            : request.path.endsWith('/archive') ? Response.json({ success: true, archivedAt: 1234 }) : undefined);
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        const { sessionArchiveWithServerScope } = await import('@/sync/ops/sessions');
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');
        const target = scope === 'global' ? null : { serverId: localVoiceHomeId, sessionId: 'session-1' };
        try {
            await lifecycle.toggle(target);
            const first = voiceSessionBindingStore.getState().getByControlSessionId(VOICE_AGENT_GLOBAL_SESSION_ID)!;
            const history = readVoiceSessionOwnerMetadataFromState(storage.getState(), first.conversationSessionId);
            if (!history) throw new Error('Expected admitted Voice conversation metadata');
            await lifecycle.stop(VOICE_AGENT_GLOBAL_SESSION_ID);
            const carrier = storage.getState().sessions[first.conversationSessionId]!;
            storage.__setState({ sessions: { ...storage.getState().sessions,
                [carrier.id]: { ...carrier, active: false },
            } });
            expect(await sessionArchiveWithServerScope(carrier.id, { serverId: localVoiceHomeId })).toMatchObject({ success: true });
            seedArchive(carrier.id, 1234);
            if (fromHistory) {
                // Explicit continuation must retain A even after today's recipe
                // changes and a newer compatible B is available to idle Start.
                const currentVoice = storage.getState().settings.voice;
                const currentConfig = readLocalConversationVoiceSettings(currentVoice);
                const newerMetadata = { machineId: history.machineId, path: history.path, host: 'voice.test',
                    flavor: history.flavor, connectedServices: history.connectedServices,
                    voiceConversationScopeV1: history.voiceConversationScopeV1,
                    systemSessionV1: history.systemSessionV1, permissionMode: 'safe-yolo' } satisfies NonNullable<ReturnType<typeof createSessionFixture>['metadata']>;
                const newer = createSessionFixture({ id: 'voice-current-session', serverId: localVoiceHomeId,
                    active: true, presence: 'online', updatedAt: carrier.updatedAt + 1, metadata: newerMetadata });
                storage.__setState({ sessions: { ...storage.getState().sessions, [newer.id]: newer },
                    settings: { ...storage.getState().settings, voice: { ...currentVoice,
                        providers: { ...currentVoice.providers, local_conversation: { schemaVersion: 1,
                            config: { ...currentConfig, agent: { ...currentConfig.agent, permissionIntent: 'safe-yolo' } } } },
                    } } });
                replaceLocalVoiceSessionHttpSeed(newer.id, createPlainSessionCurrentProjectionRecordFixture({
                    id: newer.id, active: true, archivedAt: null, metadata: newerMetadata,
                }));
            }
            holdResume = true;
            const restart = lifecycle.toggle(fromHistory ? { serverId: localVoiceHomeId, sessionId: carrier.id } : target);
            const outcome = restart.then(() => null, error => error);
            await Promise.race([outcome, resumeEntered.promise]);
            const preparing = lifecycle.getSnapshot();
            const leasesBeforeReady = localVoiceSpeechOutputBoundary.getAudioSessionCoordinator().getSnapshot().leaseCount;
            const createsBeforeResumeReply = machineRpcWithServerScope.mock.calls
                .filter(([request]) => request.method === RPC_METHODS.SESSION_SPAWN_NEW).length;
            resumeReady.resolve();
            const error = await outcome;
            expect(preparing).toMatchObject({ status: 'connecting', canStop: true });
            expect(leasesBeforeReady).toBe(0);
            if (unreachable) {
                // This boundary has already accepted the Resume request. A
                // thrown Socket reply cannot prove the mutation did not run.
                expect(error).toMatchObject({ code: RPC_ERROR_CODES.OUTCOME_UNKNOWN });
                expect(lifecycle.getSnapshot()).toMatchObject({ canStop: false,
                    errorCode: 'provider_error', errorRecoveryAction: 'retry' });
                expect(localVoiceSpeechOutputBoundary.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);
                expect(machineRpcWithServerScope.mock.calls.filter(([request]) => request.method === RPC_METHODS.SESSION_SPAWN_NEW))
                    .toHaveLength(createsBeforeResumeReply);
                expect(storage.getState().sessions[carrier.id]?.archivedAt).toBeNull();
                return;
            }
            expect(error).toBeNull();
            const next = voiceSessionBindingStore.getState().getByControlSessionId(VOICE_AGENT_GLOBAL_SESSION_ID)!;
            expect(next.conversationSessionId).toBe(first.conversationSessionId);
            expect(next.conversationSessionAddress).toEqual(first.conversationSessionAddress);
            expect(next.targetSessionAddress).toEqual(first.targetSessionAddress);
            expect(lifecycle.getSnapshot()).toMatchObject({ status: 'connected', canStop: true });
            expect(storage.getState().sessions[carrier.id]?.archivedAt).toBeNull();
            expect(readVoiceSessionOwnerMetadataFromState(storage.getState(), carrier.id)?.voiceConversationScopeV1)
                .toEqual(history?.voiceConversationScopeV1);
            expect(storage.getState().sessions[next.conversationSessionId]?.archivedAt).toBeNull();
        } finally {
            resumeReady.resolve();
            await lifecycle.dispose();
            machineRpcWithServerScope.mockImplementation(incumbent);
        }
    }, 60_000);

    it('surfaces a safe retryable error when hidden Voice Home preparation fails', async () => {
        await configureAgentMode();
        const preparationFailure = Object.assign(
            new Error('machine unavailable at /Users/private/repository'),
            { code: 'VOICE_AGENT_BACKEND_TARGET_UNAVAILABLE' },
        );
        const incumbent = machineRpcWithServerScope.getMockImplementation();
        if (!incumbent) throw new Error('Missing canonical machine Socket boundary');
        machineRpcWithServerScope.mockImplementation(async (request: MachineRequest) => {
            if (request.method === RPC_METHODS.SESSION_SPAWN_NEW) {
                return ActionExecuteFailureSchema.parse({
                    ok: false, errorCode: preparationFailure.code, error: preparationFailure.message,
                });
            }
            return incumbent(request);
        });

        // Producer-declared Action codes survive failure projection (2b34aa788d7);
        // the Voice boundary keeps that typed cause without private error prose.
        await expect(localVoiceEngine.toggleLocalVoiceTurn('')).rejects.toMatchObject({ code: preparationFailure.code });

        expect(await getLocalConversationSnapshot()).toMatchObject({
            adapterId: 'local_conversation',
            sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            status: 'disconnected',
            errorCode: 'provider_error',
            errorMessage: preparationFailure.code,
            errorRecoveryAction: 'retry',
        });
        const { getVoiceConversationRuntimeSnapshot } = await import('@/voice/runtime/machine/voiceConversationRuntimeStore');
        expect(getVoiceConversationRuntimeSnapshot().error).toHaveProperty('cause.code', preparationFailure.code);
        expect(JSON.stringify(getVoiceConversationRuntimeSnapshot().error)).not.toContain(preparationFailure.message);
    }, 60_000);

    it.each(['spawn', 'resume', 'lazy-run'] as const)('refreshes the admitted Agent inventory after a signed-out %s refusal', async ingress => {
        await configureAgentMode();
        const storage = await getStorage();
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
        const { refreshMachineAgents, readMachineAgentsForScope } = await import('@/agents/machineAgents/useMachineAgents');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Missing admitted Voice Account');
        const machine = storage.getState().machines['machine-1'];
        if (!machine) throw new Error('Missing admitted Voice Machine');
        await publishMachineInventoryForTest(lifetime.scope, [machine]);
        const projection = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1,
                agentsById: Object.fromEntries(['claude', 'codex'].map(agentId => [agentId, {
                    id: agentId, title: agentId, identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agentId as 'claude' | 'codex'],
                    capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
                }])),
            }),
        }));
        let signedOut = false;
        let refuseLaunch = ingress !== 'resume';
        const incumbent = machineRpcWithServerScope.getMockImplementation();
        if (!incumbent) throw new Error('Missing canonical machine Socket boundary');
        machineRpcWithServerScope.mockImplementation(async (request: MachineRequest) => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                const input = request.payload as { sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } };
                return input.sectionRead ? projection.read(input.sectionRead.digest, input.sectionRead.offset, input.sectionRead.includeDigests) : projection.manifest;
            }
            if (request.method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1,
                results: Object.fromEntries(['claude', 'codex'].map(agentId => [`cli.${agentId}`, { ok: true, checkedAt: Date.now(), data: {
                    agentId, title: agentId, installed: true, available: true, version: '1', latestVersion: '1',
                    update: { supported: false, command: null }, platform: { supported: true }, dependencies: [],
                    install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null },
                    signIn: { status: signedOut && agentId === 'claude' ? 'signedOut' : 'signedIn', loginSupport: 'login_terminal' },
                } }])) };
            if (refuseLaunch && (ingress === 'spawn' && request.method === RPC_METHODS.SESSION_SPAWN_NEW
                || ingress === 'resume' && (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE
                    || request.method === RPC_METHODS.SPAWN_HAPPY_SESSION))) {
                signedOut = true;
                if (ingress === 'resume') return { type: 'error', errorCode: 'agent_signed_out', errorMessage: 'agent_signed_out' };
                SessionSpawnNewInputV2Schema.parse(request.payload);
                return SessionSpawnNewResultV1Schema.parse({
                    type: 'error', code: 'agent_signed_out', agentId: 'claude', retryable: false,
                });
            }
            return incumbent(request);
        });
        const sessionIncumbent = sessionRpcWithServerScope.getMockImplementation();
        if (!sessionIncumbent) throw new Error('Missing canonical Session Socket boundary');
        sessionRpcWithServerScope.mockImplementation(async request => {
            if (ingress === 'lazy-run' && (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START
                || request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1)) {
                signedOut = true;
                return { ok: false, errorCode: 'agent_signed_out', error: 'agent_signed_out',
                    details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
            }
            return sessionIncumbent(request);
        });
        publishMachineContributionRegistryProjectionInvalidation({ machineId: machine.id, serverId: lifetime.scope.serverId }, 'refresh');
        await refreshMachineAgents({ serverId: lifetime.scope.serverId, machineId: machine.id, accountLifetime: lifetime, force: true });
        const readAgent = (agentId: string) => readMachineAgentsForScope(lifetime, machine.id).agents.find(agent => agent.agentId === agentId);
        expect(readAgent('claude')).toMatchObject({ state: 'ready', stale: false });
        const { createVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleController');
        const lifecycle = createVoiceSessionLifecycleController();
        lifecycle.setConfiguredProviderId('local_conversation');
        try {
            const target = { serverId: localVoiceHomeId, sessionId: 'session-1' };
            if (ingress === 'resume') {
                await lifecycle.toggle(target);
                await lifecycle.stop(VOICE_AGENT_GLOBAL_SESSION_ID);
                await projectRetiredCarrier('voice-home-session');
                refuseLaunch = true;
            }
            const { createVoiceExecutionTransport } = await import('@/voice/runtime/execution/VoiceExecutionTransport');
            await expect(ingress === 'lazy-run' ? createVoiceExecutionTransport().ensureRunning(target.sessionId)
                : lifecycle.toggle(ingress === 'resume' ? target : null)).rejects.toMatchObject(
                    ingress === 'lazy-run' ? { rpcErrorCode: 'agent_signed_out' } : { code: 'agent_signed_out' });
            expect(signedOut).toBe(true);
            expect(readAgent('claude')).toMatchObject({ state: 'needsSignIn', stale: false, signIn: { native: { status: 'signedOut' } } });
            expect(readAgent('codex')).toMatchObject({ state: 'ready', stale: false });
            if (ingress !== 'lazy-run') expect(lifecycle.getSnapshot()).toMatchObject({
                status: 'error', canStop: false,
                errorCode: 'authentication_required', errorMessage: 'agent_signed_out',
                errorRecoveryAction: 'connect_agent', errorPresentation: 'error',
            });
            expect(localVoiceSpeechOutputBoundary.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);
        } finally {
            sessionRpcWithServerScope.mockImplementation(sessionIncumbent);
            machineRpcWithServerScope.mockImplementation(incumbent);
            await lifecycle.dispose();
        }
    }, 60_000);

    it('does not start capture when Voice Home preparation settles after Stop', async () => {
        await configureAgentMode();
        let resolveBinding!: () => void;
        interceptVoiceSpawn(async () => {
            await new Promise<void>((resolve) => {
                resolveBinding = resolve;
            });
        });

        const start = localVoiceEngine.toggleLocalVoiceTurn('');
        await waitForLocalVoiceBoundaryEvent(`rpc:${RPC_METHODS.SESSION_SPAWN_NEW}`);
        expect(resolveBinding).toBeTypeOf('function');
        await localVoiceEngine.stopLocalVoiceSession();
        resolveBinding();
        await start;

        expect(localVoiceSpeechOutputBoundary.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);

        expect(await getLocalConversationSnapshot()).toMatchObject({
            adapterId: 'local_conversation',
            sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            status: 'disconnected',
            canStop: false,
        });
    }, 60_000);

    it('does not overwrite a newer adapter owner when stale Voice Home preparation fails', async () => {
        await configureAgentMode();
        let rejectBinding!: (error: Error) => void;
        interceptVoiceSpawn(async () => {
            await new Promise<void>((_resolve, reject) => {
                rejectBinding = reject;
            });
        });

        const start = localVoiceEngine.toggleLocalVoiceTurn('');
        void start.catch(() => {});
        await waitForLocalVoiceBoundaryEvent(`rpc:${RPC_METHODS.SESSION_SPAWN_NEW}`);
        expect(rejectBinding).toBeTypeOf('function');
        const providerId = 'happier.voice.elevenlabs/realtime-elevenlabs';
        const storage = await getStorage();
        const [{ createElevenLabsByoSettings, answerElevenLabsProviderApi }, { pushRuntimeFetchOverlay },
            { acceptHostedVoiceProcessing }, { resolveDeviceLocalSettingsSecretsKey }, { sealSecretsDeep },
            { createBuiltinVoiceAdapterAssembly }, { createSessionMetadataHttpBoundary },
            { buildVoiceTranscriptHistorySessionMetadata, VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG },
            { SessionLookupByTagsRequestV2Schema, SessionLookupByTagsResponseV2Schema },
            { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1, createPlainSessionOwnerMetadataEnvelopeV1 },
            { answerVoiceRealtimePreparationHttpRequest }, { PROMPT_LIBRARY_ROWS_ROUTE_V1 }] = await Promise.all([
            import('@/dev/testkit/harness/elevenLabsVoiceRuntime'),
            import('@/utils/system/runtimeFetch'),
            import('@happier-dev/protocol/voice/settings/providerSelection'),
            import('@/auth/storage/deviceLocalSecretKey'),
            import('@/sync/encryption/secretSettings'),
            import('@/dev/testkit/harness/builtinVoiceAdapters'),
            import('@/dev/testkit/harness/sessionMetadataHttpBoundary'),
            import('@/voice/persistence/voiceTranscriptHistorySession'),
            import('@happier-dev/protocol/sessions/control/contract'),
            import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1'),
            import('@/dev/testkit/harness/voiceRealtimePreparationHttpBoundary'),
            import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1'),
        ]);
        // ElevenLabs starts only on its bring-your-own path (f5d18447478 made BYO the
        // default; hosted conversation is authorized for Happier Voice alone), and every
        // third-party Start needs the Account's processing acknowledgement (eb3c6205bd3).
        // The saved key is held sealed under this device's local custody, as the store keeps it at rest.
        const scope = storage.getState().settingsScope;
        if (!scope) throw new Error('Expected hydrated Voice Home Settings');
        const settingsSecretsKey = await resolveDeviceLocalSettingsSecretsKey(scope);
        if (!settingsSecretsKey) throw new Error('Expected device-local Settings secret custody');
        const accepted = { ...storage.getState().settings, voice: acceptHostedVoiceProcessing(storage.getState().settings.voice) };
        const byoSettings = sealSecretsDeep(await createElevenLabsByoSettings({ hydrated: accepted,
            settingsVersion: storage.getState().settingsVersion ?? 0 }), settingsSecretsKey);
        storage.__setState({ settings: byoSettings });
        // The ElevenLabs HTTP API is the external provider edge; Home requests keep their route.
        const restoreRuntimeFetch = pushRuntimeFetchOverlay(next => async (input, init) =>
            await answerElevenLabsProviderApi(input, init) ?? await next(input, init));
        const history = createSessionFixture({ id: 'binding-provider-history', serverId: localVoiceHomeId,
            encryptionMode: 'plain', active: false, metadata: { path: '/voice', host: 'test',
                ...buildVoiceTranscriptHistorySessionMetadata() } });
        const historyHttp = createSessionMetadataHttpBoundary(() => ({ [history.id]: history }));
        const owner = createSessionOwnerMetadataV1({ metadata: history.metadata });
        if (!owner.ok) throw new Error('Expected canonical history metadata owner');
        historyHttp.createSessionFromPost(history.id, { method: 'POST', body: JSON.stringify({
            tag: VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG, metadataLayoutVersion: 1,
            sharedMetadata: { ciphertext: JSON.stringify(projectSessionSharedMetadataV1({ metadata: history.metadata, agentState: null })) },
            ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata),
            agentState: null, dataEncryptionKey: null, encryptionMode: 'plain',
        }) });
        setLocalVoiceHttpResponder(request => {
            const init = { method: request.method,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) };
            if (request.path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return answerVoiceRealtimePreparationHttpRequest(
                request.url, storage.getState().settings) ?? undefined;
            if (request.path === '/v1/voice/session/complete' || request.path === '/v1/voice/session/release') return Response.json({ ok: true });
            if (request.path === '/v1/sessions' && request.method === 'POST') return historyHttp.createSessionFromPost(history.id, init);
            if (request.path === '/v2/sessions/lookup-by-tags') {
                const lookup = SessionLookupByTagsRequestV2Schema.parse(request.body);
                if (!lookup.tags.includes(VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG)) return undefined;
                const response = historyHttp.handle(`https://local-voice-actions.example.test/v2/sessions/${history.id}`);
                if (!response) throw new Error('Expected persisted history HTTP response');
                return response.json().then(body => Response.json(SessionLookupByTagsResponseV2Schema.parse({ sessions: [body.session] })));
            }
            if (request.path === `/v2/sessions/${history.id}` || request.path.startsWith(`/v2/sessions/${history.id}/`)) {
                return historyHttp.handle(request.url, init) ?? undefined;
            }
            return undefined;
        });
        let releaseSdk!: () => void;
        const sdkGate = new Promise<void>(resolve => { releaseSdk = resolve; });
        const sdkEntered = createDeferred<void>();
        elevenLabsSdk.startSession.mockImplementation(async () => {
            sdkEntered.resolve();
            await sdkGate;
            return { getId: () => 'binding-provider-conversation', endSession: async () => {},
                setMicMuted() {}, setVolume() {}, sendUserMessage() {}, sendContextualUpdate() {} };
        });
        const assembly = (await createBuiltinVoiceAdapterAssembly());
        const newerAdapter = assembly.adapters.find(adapter => adapter.id === providerId);
        if (!newerAdapter) throw new Error('Expected generated ElevenLabs adapter');
        const { getVoiceAdapterRegistry, registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
        const previousAdapters = getVoiceAdapterRegistry().list();
        registerVoiceAdapters(assembly.adapters);
        const { voiceConversationRuntimeMachine } = await import('@/voice/runtime/machine/VoiceConversationRuntimeMachine');
        const newerStart = newerAdapter.start({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            requestedTargetSessionAddress: null, initialContext: '' });
        void newerStart.catch(() => {});
        try {
            await sdkEntered.promise;
            expect(elevenLabsSdk.startSession).toHaveBeenCalledOnce();
            expect(newerAdapter.getSnapshot()).toMatchObject({ adapterId: providerId, status: 'connecting' });
            rejectBinding(Object.assign(new Error('stale local failure'), {
                code: 'VOICE_AGENT_BACKEND_TARGET_UNAVAILABLE',
            }));
            await start;

            expect(voiceConversationRuntimeMachine.getSnapshot()).toMatchObject({
                adapterId: providerId,
                controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
                state: 'connecting',
                error: null,
            });
        } finally {
            rejectBinding(new Error('Binding fixture cleanup'));
            releaseSdk();
            await Promise.allSettled([start, newerStart]);
            await newerAdapter.stop({ sessionId: VOICE_AGENT_GLOBAL_SESSION_ID });
            await assembly.dispose();
            registerVoiceAdapters(previousAdapters);
            setLocalVoiceHttpResponder(null);
            restoreRuntimeFetch();
        }
    }, 60_000);
});
