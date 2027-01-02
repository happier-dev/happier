import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { z } from 'zod/mini';
import { readStoredSessionMessages, type Message } from '@happier-dev/session-core/messages';
import type { PartialOptions } from '@elevenlabs/client';
import { PendingLocalIdSchema } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { PendingRequestedActionV1Schema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { StrictSessionStoredMessageContentEnvelopeSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { SessionMessageRoleSchema } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { pendingDeliveryStatusV1ToPersistedFields, type PendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { VoiceAgentTurnV1Schema } from '@happier-dev/protocol/messages/structured/voiceAgentTurnV1';
import { UsageTimingBoundsV1Schema } from '@happier-dev/protocol/usage/usageWorkEvidence';

import { renderScreen, waitForTestEvent } from '@/dev/testkit';
import { observeStorageSubscriptionDeliveries } from '@/dev/testkit/performance/storageSubscriptionCensus';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionMessagesFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createConnectedPurposeCatalogHttpBoundary } from '@/dev/testkit/harness/connectedAccountCatalogBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { normalizeVoiceSettingsLocalDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { acceptHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';
import { HAPPIER_HOSTED_VOICE_PROVIDER_ID } from '@happier-dev/protocol/voice/settings/providerSettings';
import type { CanonicalVoiceTranscriptAttempt } from '@/voice/transcript/canonicalProjector';

// The exercised SDK is the web transport; jsdom alone does not select the
// platform supplied by React Native's OS boundary.
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: { OS: 'web' },
}));
// Install the Socket/network SDK before Sync and provider consumers retain it.
const network = await installSessionOpsNetworkBoundary();
const providerMessages: string[] = [];
vi.doMock('@elevenlabs/client/web', () => ({ Conversation: {
    async startSession(options: PartialOptions) {
        options.onConnect?.({ conversationId: 'first-success-provider-conversation' });
        return { getId: () => 'first-success-provider-conversation', endSession: async () => {},
            setVolume: (_input: { volume: number }) => {}, setMicMuted: (_muted: boolean) => {},
            sendUserMessage: (text: string) => { providerMessages.push(text); },
            sendContextualUpdate: (_text: string) => {} };
    },
} }));
await loadSyncSingletonForTests();
const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { storage } = await import('@/sync/domains/state/storage');
const { sync } = await import('@/sync/sync');
const { voiceSettingsParse } = await import('@/sync/domains/settings/voiceSettings');
const { applySettings } = await import('@/sync/domains/settings/settings');
const { answerElevenLabsProviderApi, createElevenLabsByoServerSettings } = await import('@/dev/testkit/harness/elevenLabsVoiceRuntime');
const { pushRuntimeFetchOverlay } = await import('@/utils/system/runtimeFetch');
const { getVoiceAdapterRegistry, registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
const { buildVoiceTranscriptHistorySessionMetadata } = await import('@/voice/persistence/voiceTranscriptHistorySession');
const { writeVoiceConversationScopeMetadata } = await import('@/voice/persistence/voiceConversationScopeMetadata');
const { VoiceSessionRuntime } = await import('@/voice/session/VoiceSessionRuntime');
const { getVoiceSessionLifecycleController } = await import('@/voice/session/voiceSessionLifecycleControllerStore');
const { voiceSessionManager } = await import('@/voice/session/voiceSession');
const { readVoiceSessionOwnerMetadataFromState } = await import('@/voice/shared/readVoiceSessionOwnerMetadata');
const { useVoiceAttemptControl, VOICE_ATTEMPT_IDLE_TARGET_GLOBAL } = await import('@/components/voice/attempt/useVoiceAttemptControl');
const { VoiceComposerPlanet } = await import('@/components/voice/composer/VoiceComposerPlanet');
const { VoiceMarkArt } = await import('@/components/voice/presence/VoiceMark');
const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
const { getVoiceSessionPresentedAttemptId, resetVoiceSessionRuntimeStateForTests, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
const { beginCanonicalVoiceTranscriptAttempt, clearLocalVoiceCapturePartial, projectCanonicalVoiceTranscriptEvent, projectLocalVoiceCapturePartial, releaseCanonicalVoiceTranscriptConversation } = await import('@/voice/transcript/voiceConversationTranscript');
const { voiceRuntimeLevelStore } = await import('@/voice/runtime/levels/voiceRuntimeLevelStore');
const { deriveCanonicalVoiceTranscriptEntryId } = await import('@/voice/transcript/canonicalProjector');
const { sendVoiceSessionComposerText } = await import('@/voice/binding/sendVoiceSessionComposerText');
const { VoiceSetupFirstSuccessRuntime } = await import('./VoiceSetupFirstSuccessRuntime');
const { VoiceSetupPanel } = await import('./VoiceSetupPanel');
const { useVoiceSetupBlock } = await import('./VoiceSetupItem');
const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
const initialAdapters = getVoiceAdapterRegistry().list();
const providerId = 'happier.voice.elevenlabs/realtime-elevenlabs';
let homeSequence = 0;
const pendingPostSchema = z.strictObject({ localId: PendingLocalIdSchema, content: StrictSessionStoredMessageContentEnvelopeSchema,
    messageRole: z.literal('user'), deliveryMode: z.optional(z.literal('external_handoff')),
    requestedAction: PendingRequestedActionV1Schema, targetMachineId: z.optional(z.string()),
    usageTimingV1: z.optional(z.nullable(UsageTimingBoundsV1Schema)) });
const messagePostSchema = z.strictObject({ localId: z.string().check(z.minLength(1)),
    content: StrictSessionStoredMessageContentEnvelopeSchema, messageRole: SessionMessageRoleSchema,
    usageTimingV1: z.optional(z.nullable(UsageTimingBoundsV1Schema)) });

it.each([
    { source: 'canonical', endBeforeReply: false, restartBeforeInput: false },
    { source: 'canonical', endBeforeReply: true, restartBeforeInput: false },
    { source: 'durable', endBeforeReply: false, restartBeforeInput: false },
    { source: 'durable', endBeforeReply: true, restartBeforeInput: false },
    { source: 'durable', endBeforeReply: false, restartBeforeInput: false, replyBeforeInput: true },
    { source: 'canonical', endBeforeReply: true, restartBeforeInput: true },
    { source: 'readout', endBeforeReply: false, restartBeforeInput: false, readout: 'hosted' },
    { source: 'readout', endBeforeReply: false, restartBeforeInput: false, readout: 'hidden-local' },
    { source: 'readout', endBeforeReply: false, restartBeforeInput: false, readout: 'open-local' },
    { source: 'readout', endBeforeReply: false, restartBeforeInput: false, readout: 'other-home' },
] as const)('shows the $source result in Setup ($readout, reply after End: $endBeforeReply, second Try: $restartBeforeInput, reply persisted first: $replyBeforeInput)', async (scenario) => {
    const { source, endBeforeReply, restartBeforeInput } = scenario;
    const readout = 'readout' in scenario ? scenario.readout : null;
    const liveTry = source === 'canonical' && !endBeforeReply;
    const replyBeforeInput = 'replyBeforeInput' in scenario && scenario.replyBeforeInput;
    const initial = storage.getState();
    const locks = installWebLockManagerMock();
    network.resetRequests();
    providerMessages.length = 0;
    const artifact = createHomeHubArtifactHttpBoundary('completion-account');
    const metadata = createSessionMetadataHttpBoundary(() => storage.getState().sessions);
    const prompts = createPromptLibraryCatalogBoundary({ settingsVersion: 1 });
    const purposes = createConnectedPurposeCatalogHttpBoundary();
    const features = createRootLayoutFeaturesResponse();
    features.capabilities.session.pendingInput = { protocolVersion: 1 };
    features.features.voice.enabled = true;
    features.features.voice.happierVoice.enabled = true;
    const machine = createPlainMachineRowFixture({ id: 'machine-1', accountId: 'completion-account' });
    const voice = voiceSettingsParse({
        providerId,
        executionMachine: { mode: 'fixed', machineId: machine.id },
        privacy: { hostedProcessingAcceptedV1: true },
    });
    const hydrated = applySettings(initial.settings, normalizeVoiceSettingsLocalDelta({ voice }, initial.settings));
    let settings: Awaited<ReturnType<typeof createElevenLabsByoServerSettings>>;
    let pending: z.infer<typeof pendingPostSchema> | null = null;
    let deliveryStatus: PendingDeliveryStatusV1 | null = null;
    let messageSequence = 10;
    const transcriptWrites: z.infer<typeof messagePostSchema>[] = [];
    const httpEvents: string[] = [];
    const connection = await restoreServerAccountForTest({ serverUrl: `https://voice-completion-${++homeSequence}.example.test`,
        accountId: 'completion-account', credentialScope: 'restored-home',
        credentials: { token: createAccountTokenForTests('completion-account', { currentAccount: true }) },
        prepareHome: async (home) => {
            settings = await createElevenLabsByoServerSettings({ serverId: home.id, accountId: 'completion-account',
                hydrated, settingsVersion: 1 });
        },
        request: createSessionReadBatchFetchBoundary(async (input, init) => {
            const path = new URL(String(input)).pathname;
            const purposeResponse = await purposes.handle(input, init);
            if (purposeResponse) return purposeResponse;
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: 'completion-account' }));
            if (path === '/v1/account/encryption/currentness') {
                return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 1 }));
            }
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: settings }, version: 1 });
            if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list` && init?.method === 'POST') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v1/machines') return Response.json([machine]);
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                return createMachineReadBatchResponseFixture(init.body, id => id === machine.id ? machine : null);
            }
            if (path === '/v1/machines/machine-1') return Response.json({ machine });
            if (path.endsWith('/messages')) {
                if (init?.method === 'POST') {
                    const message = messagePostSchema.parse(JSON.parse(String(init.body)));
                    transcriptWrites.push(message);
                    return Response.json({ didWrite: true, message: { id: `completion-message-${++messageSequence}`,
                        localId: message.localId, seq: messageSequence, createdAt: 1 } });
                }
                return Response.json({ messages: [], hasMore: false });
            }
            const promptResponse = await prompts.handle(path, init);
            if (promptResponse) return promptResponse;
            const pendingPath = '/v2/sessions/conversation/pending';
            if (path === pendingPath && init?.method === 'POST') {
                pending = pendingPostSchema.parse(JSON.parse(String(init.body)));
                expect(pending.deliveryMode).toBe('external_handoff');
                deliveryStatus = { status: 'external_handoff' };
                httpEvents.push(`enqueue:${pending.localId}`);
                return Response.json({ didWrite: true, requestedAction: pending.requestedAction,
                    pending: { localId: pending.localId, deliveryStatus } });
            }
            if (path === `${pendingPath}/durable-current-input/delivery/handled`) {
                httpEvents.push('handled:durable-current-input');
                deliveryStatus = null;
                return Response.json({ success: true });
            }
            if (path === pendingPath) {
                if (!pending || !deliveryStatus) return Response.json({ pending: [] });
                const fields = pendingDeliveryStatusV1ToPersistedFields(deliveryStatus);
                return Response.json({ pending: [{ localId: pending.localId, messageRole: pending.messageRole, content: pending.content,
                    requestedAction: pending.requestedAction, status: fields.status, deliveryStatus,
                    ...(fields.deliveryState ? { deliveryState: fields.deliveryState } : {}),
                    position: 1, createdAt: 1, updatedAt: 1, discardedAt: null, discardedReason: fields.discardedReason,
                    authorAccountId: 'completion-account', accountActor: null }] });
            }
            const response = await artifact.request(input, init);
            return response.status === 404 ? await metadata.handle(input, init)
                ?? createEmptyAccountBootstrapHttpResponse(path, init) : response;
        }) });
    const restoreRuntimeFetch = pushRuntimeFetchOverlay(next => async (input, init) =>
        await answerElevenLabsProviderApi(input, init) ?? await next(input, init));
    const scope = { serverId: connection.home.id, accountId: 'completion-account' };
    const conversation = { serverId: readout === 'other-home' ? 'retained-home' : scope.serverId, sessionId: 'conversation' };
    const conversationScope = { ...scope, serverId: conversation.serverId };
    const binding = { adapterId: 'local_conversation', controlSessionId: 'control', conversationSessionId: conversation.sessionId,
        conversationSessionAddress: conversation, transcriptMode: 'synthetic' as const, lifetime: 'runtime_attempt' as const,
        targetSessionAddress: null, updatedAt: 1 };
    const meta = { happier: { kind: 'conversation_turn.v1', payload: { v: 1 },
        conversationTurnOriginV1: { v: 1, channel: 'realtime_conversation', modality: 'voice' } } } as const;
    let messages: readonly Message[] = [
        { kind: 'user-text', id: 'input', localId: 'voice-realtime:current:user:input', seq: 11, createdAt: 1, text: 'hello', meta },
        { kind: 'agent-text', id: 'reply', localId: 'voice-realtime:current:assistant:reply', seq: 12, createdAt: 2, text: 'Hi', meta },
    ];
    let canonicalAttempt: CanonicalVoiceTranscriptAttempt | null = null;
    let tryCommits = 0;
    const countTryCommit = () => { tryCommits += 1; };
    const publish = (rows: readonly Message[]) => storage.setState((state) => ({
        sessionMessages: { ...state.sessionMessages, conversation: createSessionMessagesFixture({ isLoaded: true,
            messageIdsOldestFirst: rows.map((row) => row.id), messagesById: Object.fromEntries(rows.map((row) => [row.id, row])) }) },
    }));
    function Scene() {
        const control = useVoiceAttemptControl(VOICE_ATTEMPT_IDLE_TARGET_GLOBAL);
        const setup = useVoiceSetupBlock({ layout: 'wide', inPlace: true,
            attemptTarget: readout === 'hosted' ? VOICE_ATTEMPT_IDLE_TARGET_GLOBAL
                : { kind: 'session', sessionAddress: conversation } });
        const panel = setup?.renderPanel?.({ close() {} });
        return <>
            {source === 'durable' ? <VoiceSessionRuntime /> : <VoiceSetupFirstSuccessRuntime />}
            {panel}
            {liveTry && React.isValidElement<React.ComponentProps<typeof VoiceSetupPanel>>(panel) && (
                <React.Profiler id="voice-setup-try" onRender={countTryCommit}>{panel.props.renderTry}</React.Profiler>
            )}
            <VoiceComposerPlanet pose="ready" muted={false} markEvent={control.markEvent}
                accessibilityLabel="Voice" accessibilityHint="Voice" onPress={() => {}} />
        </>;
    }
    let screen: Awaited<ReturnType<typeof renderScreen>> | null = null;
    const carrierDelivery = observeStorageSubscriptionDeliveries((paths, origin) =>
        origin.includes('/voice/session/VoiceSessionRuntime.tsx') && paths.some(path => path[1] === 'sessions'));
    try {
        const session = createSessionFixture({ id: 'conversation', serverId: conversation.serverId, seq: 10 });
        if (!session.metadata) throw new Error('Conversation Session metadata missing');
        storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope,
            sessions: { conversation: { ...session, metadata: writeVoiceConversationScopeMetadata(
                { ...session.metadata, ...buildVoiceTranscriptHistorySessionMetadata() }, { kind: 'voice_home' }) } } });
        publish([]);
        if (source !== 'durable') canonicalAttempt = beginCanonicalVoiceTranscriptAttempt({ conversationSessionId: conversation.sessionId });
        else {
            await sync.refreshAccountSettingsFromServer(1, scope);
            await sync.refreshMachines();
        }
        if (readout === 'hosted') {
            storage.getState().applySettingsLocal(normalizeVoiceSettingsLocalDelta({
                voice: acceptHostedVoiceProcessing(voiceSettingsParse({ providerId: HAPPIER_HOSTED_VOICE_PROVIDER_ID })),
            }, storage.getState().settings));
        }
        setVoiceSessionSnapshot({ adapterId: null, sessionId: null, status: 'disconnected', mode: 'idle', canStop: false });
        screen = await renderScreen(<InjectedAuthProvider credentials={connection.credentials}><Scene /></InjectedAuthProvider>);
        if (readout && canonicalAttempt) {
            const mounted = screen;
            const attempt = canonicalAttempt;
            const hosted = readout === 'hosted';
            const openLocal = readout === 'open-local';
            const otherHome = readout === 'other-home';
            const adapterId = hosted ? HAPPIER_HOSTED_VOICE_PROVIDER_ID : binding.adapterId;
            const controlSessionId = hosted ? VOICE_AGENT_GLOBAL_SESSION_ID
                : openLocal ? conversation.sessionId : binding.controlSessionId;
            const bound = { ...binding, adapterId, controlSessionId };
            const connected = { adapterId, sessionId: controlSessionId, status: 'connected', mode: 'listening', canStop: true } as const;
            const context = { accountScope: conversationScope, conversationScope: { kind: 'voice_home' } as const };
            const assertHeard = (text: string) => {
                expect(mounted.findByTestId('voice-setup.try.heard')?.props.children).toBe(text);
            };
            const project = (sequence: number, role: 'user' | 'assistant', text: string,
                type: 'voice.transcript.updated' | 'voice.transcript.final' | 'voice.transcript.corrected' = 'voice.transcript.updated') => {
                expect(projectCanonicalVoiceTranscriptEvent({
                    conversationSessionId: conversation.sessionId,
                    event: { v: 1, type, epoch: attempt.epoch, sequence,
                        revision: sequence, eventId: `readout-${sequence}`, itemId: role,
                        role, text, provenance: 'live' },
                })?.status).toBe('applied');
            };

            await act(async () => {
                if (hosted || otherHome) voiceSessionBindingStore.getState().bind(bound);
                setVoiceSessionSnapshot(connected, otherHome ? bound : null, context);
            });
            expect(mounted.findByTestId('voice-setup.try')).not.toBeNull();
            expect(mounted.findAllByTestId('voice-setup.try.heard')).toHaveLength(0);
            await act(async () => {
                if (hosted) project(1, 'user', 'What');
                else projectLocalVoiceCapturePartial(otherHome ? conversation.sessionId : controlSessionId,
                    otherHome ? 'Words from the active Home' : 'What');
            });
            if (otherHome) {
                expect(mounted.findAllByTestId('voice-setup.try.heard')).toHaveLength(0);
                const now = Date.now();
                await act(async () => publish(messages.map((row, index) => ({
                    ...row, createdAt: now + index, text: index === 0 ? 'What are' : 'Reply from the retained Home',
                }))));
                assertHeard('What are');
                expect(mounted.getTextContent()).toContain('Reply from the retained Home');
                return;
            }

            assertHeard('What');
            expect(mounted.findByTestId('voice-setup.try.reply')).toBeNull();
            if (!hosted && !openLocal) {
                await act(async () => {
                    voiceSessionBindingStore.getState().bind(bound);
                    setVoiceSessionSnapshot(connected, bound, context);
                });
                assertHeard('What');
            }
            await act(async () => {
                if (hosted) project(2, 'user', 'What are');
                else projectLocalVoiceCapturePartial(conversation.sessionId, 'What are');
            });
            assertHeard('What are');
            await act(async () => {
                if (!hosted) clearLocalVoiceCapturePartial();
                project(3, 'user', 'What are', 'voice.transcript.final');
                project(4, 'assistant', 'A reply to the spoken phrase');
            });
            assertHeard('What are');
            expect(mounted.findByTestId('voice-setup.try.reply')).not.toBeNull();
            expect(mounted.getTextContent()).toContain('A reply to the spoken phrase');
            await act(async () => project(5, 'user', 'What are my', 'voice.transcript.corrected'));
            assertHeard('What are my');
            expect(mounted.findByTestId('voice-setup.try.reply')).not.toBeNull();
            expect(mounted.getTextContent()).toContain('A reply to the spoken phrase');
            return;
        }
        let starting: Promise<void> | undefined;
        if (source === 'durable') await act(async () => { starting = voiceSessionManager.toggle(conversation); });
        await act(async () => {
            if (source === 'durable') {
                await starting;
                const adapter = getVoiceAdapterRegistry().get(providerId);
                if (!adapter) throw new Error('Expected the actual provider adapter');
                expect(adapter.getSnapshot()).toMatchObject({ status: 'connected' });
                expect(getVoiceSessionPresentedAttemptId()).not.toBeNull();
            } else {
                voiceSessionBindingStore.getState().bind(binding);
                setVoiceSessionSnapshot({ adapterId: binding.adapterId, sessionId: binding.controlSessionId,
                    status: 'connected', mode: 'listening', canStop: true }, binding, { accountScope: scope, conversationScope: { kind: 'voice_home' } });
            }
        });
        if (source === 'durable') {
            // The mounted runtime publishes the continuation from an effect.
            // Let the Start act flush that effect before awaiting its HTTP ACK.
            await waitForTestEvent(storage.subscribe,
                () => readStoredSessionMessages(storage.getState(), conversation.sessionId),
                rows => rows.some(row => row.localId === transcriptWrites[0]?.localId
                    && row.realID === 'completion-message-11' && row.seq === 11));
            expect(readStoredSessionMessages(storage.getState(), conversation.sessionId))
                .toEqual(expect.arrayContaining([expect.objectContaining({
                    localId: transcriptWrites[0]?.localId, realID: 'completion-message-11', seq: 11,
                })]));
            expect(transcriptWrites).toEqual([expect.objectContaining({ messageRole: 'agent',
                content: { t: 'plain', v: expect.objectContaining({ meta: expect.objectContaining({
                    happier: expect.objectContaining({ kind: 'voice_note.v1' }),
                }) }) } })]);
        }
        if (liveTry) {
            const typed: Message = {
                kind: 'user-text', id: 'typed-echo', localId: null, seq: 11,
                createdAt: Date.now(), text: 'Typed question', meta: { sentFrom: 'web' },
            };
            await act(async () => publish([typed]));
            expect(screen.findByTestId('voice-setup.try.heard')).toBeNull();
            expect(screen.findByType(VoiceSetupPanel).props.model.facts.firstTurnComplete).toBe(false);
            await act(async () => publish([]));
            expect(tryCommits).toBeGreaterThan(0);
            tryCommits = 0;
            act(() => projectLocalVoiceCapturePartial(conversation.sessionId, 'Hello Happier'));
            try {
                expect(tryCommits).toBe(1);
                expect(screen.findByTestId('voice-setup.try.heard')).not.toBeNull();
                const meter = voiceRuntimeLevelStore.open({ channel: 'input', sourceId: 'setup-try-count' });
                try {
                    act(() => meter.write(0.25));
                    tryCommits = 0;
                    act(() => meter.write(0.5));
                    expect(tryCommits).toBe(0);
                } finally {
                    act(() => meter.close());
                }
            } finally {
                act(() => clearLocalVoiceCapturePartial());
            }
        }
        if (restartBeforeInput) await act(async () => {
            setVoiceSessionSnapshot({ adapterId: null, sessionId: null, status: 'disconnected', mode: 'idle', canStop: false });
            if (!canonicalAttempt) throw new Error('Expected canonical attempt');
            await releaseCanonicalVoiceTranscriptConversation({ conversationSessionId: conversation.sessionId,
                attemptIdentity: canonicalAttempt.attemptIdentity });
            canonicalAttempt = beginCanonicalVoiceTranscriptAttempt({ conversationSessionId: conversation.sessionId });
            setVoiceSessionSnapshot({ adapterId: binding.adapterId, sessionId: binding.controlSessionId,
                status: 'connected', mode: 'listening', canStop: true }, binding, { accountScope: scope, conversationScope: { kind: 'voice_home' } });
        });
        await act(async () => {
            if (source === 'canonical') {
                if (!canonicalAttempt) throw new Error('Expected canonical attempt');
                expect(projectCanonicalVoiceTranscriptEvent({ conversationSessionId: conversation.sessionId,
                    event: { v: 1, type: 'voice.transcript.updated', epoch: canonicalAttempt.epoch, sequence: 1,
                        revision: 1, eventId: 'input-live', itemId: 'input', role: 'user', text: 'hello', provenance: 'live' } })?.status).toBe('applied');
                const attempt = canonicalAttempt.attemptIdentity;
                const spokenAt = Date.now();
                messages = messages.map((message) => ({ ...message,
                    createdAt: message.kind === 'user-text' ? spokenAt : spokenAt + 1,
                    localId: deriveCanonicalVoiceTranscriptEntryId({ attemptIdentity: attempt,
                        role: message.kind === 'user-text' ? 'user' : 'assistant',
                        itemId: message.kind === 'user-text' ? 'input' : 'reply' }),
                }));
            } else {
                const spokenAt = Date.now();
                messages = messages.map((message) => ({ ...message,
                    createdAt: message.kind === 'user-text' ? spokenAt : spokenAt + 1,
                    seq: message.kind === 'user-text' ? messageSequence + (replyBeforeInput ? 2 : 1) : messageSequence + (replyBeforeInput ? 1 : 2),
                    localId: message.kind === 'user-text' ? 'durable-current-input' : 'durable-current-reply',
                    // Local capture's retained input and the daemon reply have
                    // different envelopes, as observed in the composed ship journey.
                    meta: message.kind === 'user-text' ? meta : { happier: { kind: 'voice_agent_turn.v1',
                        payload: VoiceAgentTurnV1Schema.parse({ v: 1, epoch: 1, voiceAgentId: 'current-agent',
                            role: 'assistant', ts: spokenAt + 1 }) } },
                }));
                expect(await sendVoiceSessionComposerText({ conversationSessionId: conversation.sessionId, text: 'hello',
                    localId: 'durable-current-input', getAdapter: getVoiceAdapterRegistry().get,
                    sessionMetadata: readVoiceSessionOwnerMetadataFromState(storage.getState(), conversation) }))
                    .toEqual({ ok: true, localId: 'durable-current-input', disposition: 'settled' });
                // The same vendor SDK also carries the real session-context
                // update emitted after the continuation note was acknowledged.
                // Observe the submitted turn, not unrelated valid context sends.
                expect(providerMessages.filter(text => text === 'hello')).toEqual(['hello']);
                expect(httpEvents).toEqual(['enqueue:durable-current-input', 'handled:durable-current-input']);
                expect(storage.getState().sessionPending.conversation?.messages ?? []).toEqual([]);
            }
        });
        if (!restartBeforeInput) await act(async () => publish([messages[0]!]));
        const events = () => screen!.findAllByType(VoiceMarkArt).map((mark) => mark.props.event);
        expect(voiceSessionBindingStore.getState().getByControlSessionId(VOICE_AGENT_GLOBAL_SESSION_ID)).toBeNull();
        expect(screen.findByType(VoiceSetupPanel).props.model.facts.firstTurnComplete).toBe(false);
        expect(events()).toEqual([null, null]);
        if (liveTry) {
            await act(async () => {
                setVoiceSessionSnapshot({ adapterId: binding.adapterId, sessionId: binding.controlSessionId,
                    status: 'connected', mode: 'thinking', canStop: true }, binding,
                    { accountScope: scope, conversationScope: { kind: 'voice_home' } });
            });
            expect(screen.getTextContent()).toContain('Thinking…');
        }
        const attemptId = getVoiceSessionPresentedAttemptId();
        if (endBeforeReply) await act(async () => {
            if (source === 'durable') await voiceSessionManager.stop(conversation.sessionId);
            else {
                setVoiceSessionSnapshot({ adapterId: null, sessionId: null, status: 'disconnected', mode: 'idle', canStop: false });
                voiceSessionBindingStore.getState().unbind(conversation.sessionId);
            }
            if (canonicalAttempt) await releaseCanonicalVoiceTranscriptConversation({ conversationSessionId: conversation.sessionId,
                attemptIdentity: canonicalAttempt.attemptIdentity });
        });
        await act(async () => publish(messages));
        expect(screen.findByType(VoiceSetupPanel).props.model.facts.firstTurnComplete).toBe(true);
        if (liveTry) {
            expect(screen.getTextContent()).toContain('Hi');
        }
        const completed = events();
        expect(completed).toEqual([{ kind: 'gather', id: `${attemptId}:first-success` }, { kind: 'gather', id: `${attemptId}:first-success` }]);
        await act(async () => publish([...messages]));
        expect(events()[0]).toBe(completed[0]);
        expect(events()[1]).toBe(completed[1]);
        if (source === 'durable' && !endBeforeReply && !replyBeforeInput) {
            carrierDelivery.reset();
            for (let index = 0; index < 5; index++) await act(async () => {
                storage.setState(state => ({ sessions: { ...state.sessions,
                    unrelated: createSessionFixture({ id: 'unrelated', serverId: scope.serverId, seq: index }),
                } }));
            });
            expect(carrierDelivery.count).toBe(0);
            const admitted = voiceSessionBindingStore.getState().getByControlSessionId(conversation.sessionId);
            if (!admitted) throw new Error('Expected the actual mounted runtime binding');
            const nextConversation = { serverId: scope.serverId, sessionId: 'next-conversation' };
            await act(async () => {
                storage.setState(state => ({ sessions: { ...state.sessions,
                    [nextConversation.sessionId]: createSessionFixture({ id: nextConversation.sessionId, serverId: scope.serverId, seq: 20 }),
                } }));
                voiceSessionBindingStore.getState().bind({ ...admitted, conversationSessionId: nextConversation.sessionId,
                    conversationSessionAddress: nextConversation, updatedAt: admitted.updatedAt + 1 });
            });
            const { getVoiceSessionPresentedBinding } = await import('@/voice/session/voiceSessionStore');
            expect(getVoiceSessionPresentedBinding()?.conversationSessionAddress).toEqual(nextConversation);
            await waitForTestEvent(storage.subscribe,
                () => readStoredSessionMessages(storage.getState(), nextConversation.sessionId),
                rows => rows.some(row => row.localId === transcriptWrites.at(-1)?.localId && row.realID !== undefined));
            carrierDelivery.reset();
            await act(async () => { storage.setState(state => ({ sessions: { ...state.sessions,
                [conversation.sessionId]: { ...state.sessions[conversation.sessionId]!, seq: 30 },
            } })); });
            expect(carrierDelivery.count).toBe(0);
            await act(async () => { storage.setState(state => ({ sessions: { ...state.sessions,
                [nextConversation.sessionId]: { ...state.sessions[nextConversation.sessionId]!, seq: 31 },
            } })); });
            expect(carrierDelivery.count).toBeGreaterThan(0);
        }
    } finally {
        const lifecycle = source === 'durable' ? getVoiceSessionLifecycleController() : null;
        await screen?.unmount();
        await lifecycle?.dispose();
        if (lifecycle) await waitForTestEvent(getVoiceAdapterRegistry().subscribe!, () => expect(getVoiceSessionLifecycleController()).not.toBe(lifecycle));
        registerVoiceAdapters(initialAdapters);
        if (canonicalAttempt) await releaseCanonicalVoiceTranscriptConversation({
            conversationSessionId: conversation.sessionId, attemptIdentity: canonicalAttempt.attemptIdentity,
        });
        if (readout) clearLocalVoiceCapturePartial();
        voiceSessionBindingStore.getState().unbind(conversation.sessionId);
        voiceSessionBindingStore.getState().unbind('next-conversation');
        carrierDelivery.restore();
        await resetVoiceSessionRuntimeStateForTests();
        restoreRuntimeFetch();
        await connection.dispose();
        locks.restore();
        storage.setState(initial, true);
    }
});
