import 'fake-indexeddb/auto';
import * as React from 'react';
import { AppState, Platform } from 'react-native';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createSessionFixture, createSessionMessagesFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { reactNativeWebAppState } from '@/dev/testkit/mocks/reactNative';
import type { Message } from '@happier-dev/session-core/messages';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { settingsParse } from '@/sync/domains/settings/settings';
import { createVoiceSettingsAccountTestHarness } from '../panels/voiceSettingsAccountTestHarness';
import { VoiceSetupBlockProjection, useVoiceSetupBlock } from './VoiceSetupItem';
import * as conversationReadiness from '../projectVoiceConversationReadiness';
import * as providerSelection from '@/voice/registry/providerSelection';

const microphone = vi.hoisted(() => ({ read: vi.fn(async () => ({
    granted: false, status: 'undetermined', canAskAgain: true, expires: 'never',
})) }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-audio', async original => ({
    ...await original<typeof import('expo-audio')>(),
    AudioModule: { getRecordingPermissionsAsync: microphone.read },
}));
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

afterEach(() => standardCleanup());

describe('Home Voice setup demand', () => {
    it('mounts no microphone or AppState work while Voice is disabled, then observes setup when enabled', async () => {
        const platform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { ...platform, value: 'ios' });
        onTestFinished(() => { Object.defineProperty(Platform, 'OS', platform); });
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ featureToggles: { voice: false } }));
        onTestFinished(account.dispose);
        const appState = vi.spyOn(AppState, 'addEventListener');
        // Observe the real projection work; spies keep the owning implementations unchanged.
        const catalog = vi.spyOn(providerSelection, 'projectVoiceProviderSelectionRows');
        const readiness = vi.spyOn(conversationReadiness, 'projectVoiceConversationReadiness');
        microphone.read.mockClear();
        const publish = vi.fn();
        const setPanelOpen = vi.fn();
        const renderProjection = () => <InjectedAuthProvider credentials={account.credentials}>
            <VoiceSetupBlockProjection layout="wide" publish={publish} presentation={{ panelOpen: false, setPanelOpen }} />
        </InjectedAuthProvider>;
        const screen = await renderScreen(renderProjection());
        onTestFinished(screen.unmount);
        expect(microphone.read).toHaveBeenCalledTimes(0);
        expect(appState).toHaveBeenCalledTimes(0);
        expect(catalog).toHaveBeenCalledTimes(0);
        expect(readiness).toHaveBeenCalledTimes(0);
        expect(publish.mock.calls.every(([item]) => item === null)).toBe(true);
        const { act } = await import('react-test-renderer');
        await act(async () => reactNativeWebAppState.emit('active'));
        expect(microphone.read).toHaveBeenCalledTimes(0);
        await act(async () => account.replaceSettings(settingsParse({ ...account.settings, featureToggles: { voice: true } })));
        expect(microphone.read).toHaveBeenCalledTimes(1);
        await act(async () => reactNativeWebAppState.emit('active'));
        expect(microphone.read).toHaveBeenCalledTimes(2);
        expect(catalog).toHaveBeenCalled();
        expect(readiness).toHaveBeenCalled();
        expect(publish.mock.calls.some(([item]) => item?.id === 'setup:voice')).toBe(true);
        publish.mockClear();
        readiness.mockClear();
        await act(async () => screen.update(renderProjection()));
        expect(publish).toHaveBeenCalledTimes(0);
        expect(readiness).toHaveBeenCalledTimes(0);
        const { storage } = await import('@/sync/domains/state/storage');
        for (let index = 0; index < 60; index++) await act(async () => {
            storage.setState(state => ({ sessionMessages: { ...state.sessionMessages,
                unrelated: createSessionMessagesFixture({ messagesVersion: index + 1 }),
            } }));
            account.replaceSettings(settingsParse({ ...account.settings, analyticsOptOut: index % 2 === 0 }),
                { version: (storage.getState().settingsVersion ?? 0) + 1 });
        });
        expect(publish).toHaveBeenCalledTimes(0);
        expect(readiness).toHaveBeenCalledTimes(0);
        expect(account.writes).toHaveLength(0);
    });

    it.each([2, 200])('reads no history rows with a saved dismissal and %i Home Sessions', async (count) => {
        const platform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { ...platform, value: 'ios' });
        onTestFinished(() => { Object.defineProperty(Platform, 'OS', platform); });
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ featureToggles: { voice: true } }));
        onTestFinished(account.dispose);
        const { createArtifactStoreBoundary, createPlainArtifactHttpFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { buildHomeHubArtifactIdV1, HOME_HUB_ARTIFACT_KIND_V1, getHomeHubDefaultLayoutV1,
            applyHomeHubLayoutIntent, HOME_HUB_BUILTIN_DEFINITIONS } = await import('@happier-dev/protocol/home');
        const { useHomeHubArtifactLayout } = await import('@/components/hub/layout/useHomeHubArtifactLayout');
        const { storage } = await import('@/sync/domains/state/storage');
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => account.scope.accountId, encryptionMode: 'plain' });
        const layout = getHomeHubDefaultLayoutV1();
        const dismissed = applyHomeHubLayoutIntent(layout, HOME_HUB_BUILTIN_DEFINITIONS, [],
            { kind: 'setup_visibility', stepId: 'setup:voice', hidden: true });
        const readable = (hidden: boolean) => ({ id: buildHomeHubArtifactIdV1(account.scope.accountId),
            isDecrypted: true as const, header: { kind: HOME_HUB_ARTIFACT_KIND_V1, v: 1, title: 'Home layout' },
            title: 'Home layout', body: JSON.stringify(hidden ? dismissed : layout), headerVersion: hidden ? 1 : 2,
            bodyVersion: hidden ? 1 : 2, seq: hidden ? 1 : 2, createdAt: 1, updatedAt: hidden ? 1 : 2 });
        artifacts.replaceStoredRow(createPlainArtifactHttpFixture(readable(true), account.scope.accountId));
        const request = account.request.getMockImplementation()!;
        account.request.mockImplementation(async (input, init) =>
            artifacts.handle(new URL(String(input)).pathname, init) ?? request(input, init));
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const readRow = vi.fn(() => false);
        const rows = Object.fromEntries(Array.from({ length: count }, (_, index) => {
            const id = 'home-row-' + index;
            const row = buildSessionListRenderableFromSession(createSessionFixture({ id, serverId: account.scope.serverId }));
            return [id, { ...row, metadata: { ...row.metadata!, get hiddenSystemSession() { return readRow(); } } }];
        }));
        storage.setState({ sessionListRowsByServerId: { [account.scope.serverId]: rows } });
        let status = 'loading';
        const publish = vi.fn();
        const appState = vi.spyOn(AppState, 'addEventListener');
        const catalog = vi.spyOn(providerSelection, 'projectVoiceProviderSelectionRows');
        microphone.read.mockClear();
        function Harness() {
            status = useHomeHubArtifactLayout().status;
            return <VoiceSetupBlockProjection layout="wide" publish={publish} />;
        }
        const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}><Harness /></InjectedAuthProvider>);
        onTestFinished(screen.unmount);
        await vi.waitFor(() => expect(status).toBe('ready'));
        expect.soft(readRow).toHaveBeenCalledTimes(0);
        expect(microphone.read).toHaveBeenCalledTimes(0);
        expect(appState).toHaveBeenCalledTimes(0);
        expect(catalog).toHaveBeenCalledTimes(0);
        expect(publish.mock.calls.every(([item]) => item === null)).toBe(true);
        const { act } = await import('react-test-renderer');
        artifacts.replaceStoredRow(createPlainArtifactHttpFixture(readable(false), account.scope.accountId));
        await act(async () => storage.getState().applyArtifacts([readable(false)]));
        expect(readRow.mock.calls.length).toBeGreaterThanOrEqual(count);
        await vi.waitFor(() => expect(publish.mock.calls.some(([item]) => item?.id === 'setup:voice')).toBe(true));
        expect(microphone.read).toHaveBeenCalledTimes(1);
        expect(account.writes).toHaveLength(0);
    });

    it('skips completed retained setup until its panel is opened', async () => {
        const platform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { ...platform, value: 'ios' });
        onTestFinished(() => { Object.defineProperty(Platform, 'OS', platform); });
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ featureToggles: { voice: true } }));
        onTestFinished(account.dispose);
        const { storage } = await import('@/sync/domains/state/storage');
        const { voiceSessionBindingStore } = await import('@/voice/binding/voiceConversationBindingStore');
        const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('@/voice/agent/voiceAgentGlobalSessionId');
        const { useHomeHubArtifactLayout } = await import('@/components/hub/layout/useHomeHubArtifactLayout');
        const sessionId = 'completed-voice-setup';
        const meta = { happier: { kind: 'conversation_turn.v1', payload: { v: 1 },
            conversationTurnOriginV1: { v: 1, channel: 'realtime_conversation', modality: 'voice' } } } as const;
        const input: Message = { kind: 'user-text', id: 'input', localId: 'voice-realtime:retained:user:input',
            seq: 1, createdAt: 1, text: 'Hello', meta };
        const reply: Message = { kind: 'agent-text', id: 'reply', localId: 'voice-realtime:retained:assistant:reply',
            seq: 2, createdAt: 2, text: 'Hi', meta };
        storage.setState(state => ({ sessions: { ...state.sessions,
            [sessionId]: createSessionFixture({ id: sessionId, serverId: account.scope.serverId }) },
        sessionMessages: { ...state.sessionMessages, [sessionId]: createSessionMessagesFixture({
            messageIdsOldestFirst: [input.id, reply.id], messagesById: { [input.id]: input, [reply.id]: reply }, isLoaded: true,
        }) } }));
        voiceSessionBindingStore.getState().bind({ adapterId: 'local_conversation', controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            conversationSessionId: sessionId, conversationSessionAddress: { serverId: account.scope.serverId, sessionId },
            transcriptMode: 'synthetic', targetSessionAddress: null, updatedAt: 1 });
        onTestFinished(() => voiceSessionBindingStore.getState().unbind(sessionId));
        const appState = vi.spyOn(AppState, 'addEventListener');
        const catalog = vi.spyOn(providerSelection, 'projectVoiceProviderSelectionRows');
        microphone.read.mockClear();
        const publish = vi.fn();
        const setPanelOpen = vi.fn();
        let status = 'loading';
        function ObservedProjection({ panelOpen }: { panelOpen: boolean }) {
            status = useHomeHubArtifactLayout().status;
            return <VoiceSetupBlockProjection layout="wide" publish={publish} presentation={{ panelOpen, setPanelOpen }} />;
        }
        const renderProjection = (panelOpen: boolean) => <InjectedAuthProvider credentials={account.credentials}>
            <ObservedProjection panelOpen={panelOpen} />
        </InjectedAuthProvider>;
        const screen = await renderScreen(renderProjection(false));
        onTestFinished(screen.unmount);
        await vi.waitFor(() => expect(status).toBe('ready'));
        expect(microphone.read).toHaveBeenCalledTimes(0);
        expect(appState).toHaveBeenCalledTimes(0);
        expect(catalog).toHaveBeenCalledTimes(0);
        const { act } = await import('react-test-renderer');
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const { serverId } = account.scope;
        const readRow = vi.fn(() => false);
        const rows = Object.fromEntries(Array.from({ length: 200 }, (_, index) => {
            const id = 'unrelated-home-row-' + index;
            const row = buildSessionListRenderableFromSession(createSessionFixture({ id, serverId }));
            return [id, { ...row, metadata: { ...row.metadata!, get hiddenSystemSession() { return readRow(); } } }];
        }));
        await act(async () => storage.setState(state => ({
            sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [serverId]: rows },
        })));
        expect(readRow).not.toHaveBeenCalled();

        await act(async () => screen.update(renderProjection(true)));
        await vi.waitFor(() => expect(microphone.read).toHaveBeenCalledTimes(1));
        expect(catalog).toHaveBeenCalled();
    });

    it.each(['microphone', 'credential'] as const)('shows withdrawn %s setup after a retained call', async (withdrawn) => {
        const platform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { ...platform, value: 'ios' });
        onTestFinished(() => { Object.defineProperty(Platform, 'OS', platform); });
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ featureToggles: { voice: true } }));
        onTestFinished(account.dispose);
        const { readLocalConversationVoiceSettings, writeLocalConversationVoiceSettings } = await import('@/sync/domains/settings/voiceSettings');
        const machineId = 'ready-voice-setup-machine';
        const { createMachineFixture } = await import('@/dev/testkit');
        const { createPlainMachineRowFixture, createPlainMachineReadHttpResponseFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const request = account.request.getMockImplementation()!;
        account.request.mockImplementation(async (input, init) => createPlainMachineReadHttpResponseFixture(
            new URL(String(input)).pathname, init, account.scope.accountId) ?? request(input, init));
        await publishMachineInventoryForTest(account.scope, [createMachineFixture({ id: machineId, activeAt: Date.now(), storageMode: 'plain',
            access: createPlainMachineRowFixture({ id: machineId, accountId: account.scope.accountId }).access })]);
        const { storage } = await import('@/sync/domains/state/storage');
        const sessionId = 'completed-voice-setup';
        const meta = { happier: { kind: 'conversation_turn.v1', payload: { v: 1 },
            conversationTurnOriginV1: { v: 1, channel: 'realtime_conversation', modality: 'voice' } } } as const;
        const input: Message = { kind: 'user-text', id: 'input', localId: 'voice-realtime:retained:user:input',
            seq: 1, createdAt: 1, text: 'Hello', meta };
        const reply: Message = { kind: 'agent-text', id: 'reply', localId: 'voice-realtime:retained:assistant:reply',
            seq: 2, createdAt: 2, text: 'Hi', meta };
        const { buildVoiceTranscriptHistorySessionMetadata } = await import('@/voice/persistence/voiceTranscriptHistorySession');
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const { serverId } = account.scope;
        const session = createSessionFixture({ id: sessionId, serverId, seq: 3, active: false,
            metadata: { path: '/', host: 'h', ...buildVoiceTranscriptHistorySessionMetadata() } });
        storage.setState(state => ({ sessions: { ...state.sessions,
            [sessionId]: session },
        sessionListRowsByServerId: { ...state.sessionListRowsByServerId,
            [serverId]: { ...state.sessionListRowsByServerId[serverId], [sessionId]: buildSessionListRenderableFromSession(session) } },
        sessionMessages: { ...state.sessionMessages, [sessionId]: createSessionMessagesFixture({
            messageIdsOldestFirst: [input.id, reply.id], messagesById: { [input.id]: input, [reply.id]: reply }, isLoaded: true,
        }) } }));
        const available = vi.spyOn(ExpoSpeechRecognitionModule, 'isRecognitionAvailable').mockReturnValue(true);
        onTestFinished(() => { available.mockRestore(); });
        const permission = { granted: true, status: 'granted', canAskAgain: true, expires: 'never' };
        const restoreMicrophone = microphone.read.getMockImplementation()!;
        microphone.read.mockImplementation(async () => ({ ...permission }));
        onTestFinished(() => { microphone.read.mockImplementation(restoreMicrophone); });

        const { act } = await import('react-test-renderer');
        let withdraw: () => void;
        if (withdrawn === 'microphone') {
            const local = readLocalConversationVoiceSettings(account.settings.voice);
            account.replaceVoice(writeLocalConversationVoiceSettings({ ...account.settings.voice, providerId: 'local_conversation',
                executionMachine: { mode: 'fixed', machineId } },
                { ...local, conversationMode: 'direct_session', stt: { ...local.stt, provider: 'device' }, tts: { ...local.tts, provider: 'device' } }));
            withdraw = () => {
                Object.assign(permission, { granted: false, status: 'denied', canAskAgain: false });
                reactNativeWebAppState.emit('active');
            };
        } else {
            const { BUNDLED_FIRST_PARTY_VOICE_CONVERSATION_RUNTIME_ENTRIES } = await import('@/voice/registry/generatedBundledVoiceRuntimeEntries');
            const { createDefaultVoiceProviderRegistry } = await import('@/voice/registry/defaultRegistry');
            const { withVoiceSettingsCredentialResource } = await import('../panels/voiceSettingsAccountTestHarness');
            const { refreshSavedSecretCatalog } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
            const entry = BUNDLED_FIRST_PARTY_VOICE_CONVERSATION_RUNTIME_ENTRIES.find(value => value.declaration.id === 'realtime-openai')!;
            const descriptor = createDefaultVoiceProviderRegistry().get(entry.providerId)!.providerSettings!;
            account.replaceVoice({ ...account.settings.voice, providerId: entry.providerId,
                providers: { ...account.settings.voice.providers, [entry.providerId]: { schemaVersion: descriptor.schemaVersion,
                    config: descriptor.defaultConfig } } });
            const unbound = account.settings;
            account.replaceSettings(await withVoiceSettingsCredentialResource(account, { settings: unbound,
                declaration: entry.declaration, pluginId: entry.pluginId, resourceId: 'retained-setup-test-key' }));
            await refreshSavedSecretCatalog(account.scope);
            withdraw = () => account.replaceSettings(unbound, { version: (storage.getState().settingsVersion ?? 0) + 1 });
        }

        const { VoiceSettingsIntentIndexScreen } = await import('../VoiceSettingsIntentIndexScreen');
        const { VoiceSetupPanel } = await import('./VoiceSetupPanel');
        const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}>
            <VoiceSettingsIntentIndexScreen />
        </InjectedAuthProvider>);
        onTestFinished(screen.unmount);
        await vi.waitFor(() => expect(screen.findByTestId('hub-setup.voice.action')).toBeNull());

        await act(withdraw);
        await vi.waitFor(() => expect(screen.findByTestId('hub-setup.voice.action')).not.toBeNull());
        await screen.pressByTestIdAsync('hub-setup.voice.action');
        await vi.waitFor(() => {
            const panel = screen.findByType(VoiceSetupPanel);
            const { facts } = (panel.props as React.ComponentProps<typeof VoiceSetupPanel>).model;
            expect(facts.firstTurnComplete).toBe(true);
            if (withdrawn === 'microphone') {
                expect(facts.microphonePermission).toBe('denied');
                expect(facts.steps.find(step => step.id === 'microphone')?.state).toBe('blocked');
            } else {
                expect(facts.readiness).toMatchObject({ code: 'credential_missing', recoveryAction: 'configure_credential' });
            }
        });
    });

    it('drops "Set up Voice" once a call has finished, and leaves it while the first one runs', async () => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ featureToggles: { voice: true } }));
        onTestFinished(account.dispose);
        const { storage } = await import('@/sync/domains/state/storage');
        const { useFinishedVoiceCall } = await import('./useFinishedVoiceCall');
        const { setVoiceSessionSnapshot, getVoiceSessionSnapshot, resetVoiceSessionStoreForTests } = await import('@/voice/session/voiceSessionStore');
        const { buildVoiceTranscriptHistorySessionMetadata } = await import('@/voice/persistence/voiceTranscriptHistorySession');
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const { act } = await import('react-test-renderer');
        onTestFinished(resetVoiceSessionStoreForTests);
        const { serverId } = account.scope;
        const keep = (seq: number) => {
            const session = createSessionFixture({ id: 'kept-call', serverId, active: false, seq,
                metadata: { path: '/', host: 'h', ...buildVoiceTranscriptHistorySessionMetadata() } });
            storage.setState(state => ({ sessions: { ...state.sessions, [session.id]: session },
                sessionListRowsByServerId: { ...state.sessionListRowsByServerId,
                    [serverId]: { ...state.sessionListRowsByServerId[serverId], [session.id]: buildSessionListRenderableFromSession(session) } } }));
        };
        const hook = await renderHook(() => useFinishedVoiceCall(true), {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={account.credentials}>{children}</InjectedAuthProvider>,
        });
        onTestFinished(hook.unmount);
        const idle = getVoiceSessionSnapshot();
        await act(async () => keep(0));
        expect(hook.getCurrent()).toBe(false); // Prepared, but nothing was ever said in it.
        await act(async () => { setVoiceSessionSnapshot({ ...idle, status: 'error' }); keep(1); });
        expect(hook.getCurrent()).toBe(false); // It connected and broke off: only this device's own note was written.
        await act(async () => { setVoiceSessionSnapshot({ ...idle, status: 'connected' }); keep(4); });
        expect(hook.getCurrent()).toBe(false);
        await act(async () => setVoiceSessionSnapshot({ ...idle, status: 'disconnected' }));
        expect(hook.getCurrent()).toBe(true); // Its words aren't loaded here, as after a reload.

        // Three calls in which nobody spoke leave three notes and no exchange.
        const { buildVoiceTranscriptNoteMeta } = await import('@/voice/transcript/voiceTranscriptNoteMeta');
        const notes: Message[] = [1, 2, 3].map(seq => ({
            kind: 'agent-text', id: `note-${seq}`, localId: null, seq, createdAt: seq, text: 'Voice continued.',
            meta: buildVoiceTranscriptNoteMeta({ continuation: { v: 1, deviceId: 'device', conversation: { serverId, sessionId: 'kept-call' } } }),
        }));
        const meta = { happier: { kind: 'conversation_turn.v1', payload: { v: 1 },
            conversationTurnOriginV1: { v: 1, channel: 'realtime_conversation', modality: 'voice' } } } as const;
        const said: Message = { kind: 'user-text', id: 'said', localId: 'voice-realtime:retained:user:said',
            seq: 4, createdAt: 4, text: 'Hello', meta };
        const reply: Message = { kind: 'agent-text', id: 'reply', localId: 'voice-realtime:retained:assistant:reply',
            seq: 5, createdAt: 5, text: 'Hi', meta };
        const load = (messages: Message[]) => storage.setState(state => ({
            sessionMessages: { ...state.sessionMessages, 'kept-call': createSessionMessagesFixture({
                isLoaded: true, messageIdsOldestFirst: messages.map(message => message.id),
                messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
            }) },
        }));
        await act(async () => load(notes));
        expect(hook.getCurrent()).toBe(false);
        await act(async () => load([...notes, said, reply]));
        expect(hook.getCurrent()).toBe(true);
    });

    it('keeps a loaded two-row exchange in call A after an empty call B ends', async () => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ featureToggles: { voice: true } }));
        onTestFinished(account.dispose);
        const { storage } = await import('@/sync/domains/state/storage');
        const { useFinishedVoiceCall } = await import('./useFinishedVoiceCall');
        const { hasRetainedVoiceInputAndReply } = await import('./voiceSetupFacts');
        const { setVoiceSessionSnapshot, getVoiceSessionSnapshot, resetVoiceSessionStoreForTests } = await import('@/voice/session/voiceSessionStore');
        const { buildVoiceTranscriptHistorySessionMetadata } = await import('@/voice/persistence/voiceTranscriptHistorySession');
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const { act } = await import('react-test-renderer');
        onTestFinished(resetVoiceSessionStoreForTests);
        const { serverId } = account.scope;
        const metadata = { path: '/', host: 'h', ...buildVoiceTranscriptHistorySessionMetadata() };
        const keep = (id: string, messages: Message[]) => {
            const session = createSessionFixture({ id, serverId, active: false, seq: messages.length, metadata });
            storage.setState(state => ({
                sessions: { ...state.sessions, [id]: session },
                sessionListRowsByServerId: { ...state.sessionListRowsByServerId,
                    [serverId]: { ...state.sessionListRowsByServerId[serverId], [id]: buildSessionListRenderableFromSession(session) } },
                sessionMessages: { ...state.sessionMessages, [id]: createSessionMessagesFixture({
                    isLoaded: true, messageIdsOldestFirst: messages.map(message => message.id),
                    messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
                }) },
            }));
        };
        const hook = await renderHook(({ enabled }) => useFinishedVoiceCall(enabled), {
            initialProps: { enabled: false },
            wrapper: ({ children }) => <InjectedAuthProvider credentials={account.credentials}>{children}</InjectedAuthProvider>,
        });
        onTestFinished(hook.unmount);
        const idle = getVoiceSessionSnapshot();
        const meta = { happier: { kind: 'conversation_turn.v1', payload: { v: 1 },
            conversationTurnOriginV1: { v: 1, channel: 'realtime_conversation', modality: 'voice' } } } as const;
        const spoken: Message = { kind: 'user-text', id: 'question', localId: 'voice-realtime:a:user:question',
            seq: 1, createdAt: 1, text: 'Question', meta };
        const answer: Message = { kind: 'agent-text', id: 'answer', localId: 'voice-realtime:a:assistant:answer',
            seq: 2, createdAt: 2, text: 'Answer', meta };
        expect(hasRetainedVoiceInputAndReply([spoken, answer])).toBe(true);
        await act(async () => {
            setVoiceSessionSnapshot({ ...idle, status: 'connected' });
            keep('call-a', [spoken, answer]);
            keep('call-b', []);
        });
        await hook.rerender({ enabled: true });
        expect(hook.getCurrent()).toBe(false);
        await act(async () => setVoiceSessionSnapshot({ ...idle, status: 'disconnected' }));
        expect(hook.getCurrent()).toBe(true);
    });

    it.each([2, 20, 200])('stops at the newest proven call after End (%i rows per call)', async (rowsPerCall) => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ featureToggles: { voice: true } }));
        onTestFinished(account.dispose);
        const { storage } = await import('@/sync/domains/state/storage');
        const { useFinishedVoiceCall } = await import('./useFinishedVoiceCall');
        const { setVoiceSessionSnapshot, getVoiceSessionSnapshot, resetVoiceSessionStoreForTests } = await import('@/voice/session/voiceSessionStore');
        const { buildVoiceTranscriptHistorySessionMetadata } = await import('@/voice/persistence/voiceTranscriptHistorySession');
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
        const { act } = await import('react-test-renderer');
        onTestFinished(resetVoiceSessionStoreForTests);
        const { serverId } = account.scope;
        const reads = Array<number>(20).fill(0);
        const meta = { happier: { kind: 'conversation_turn.v1', payload: { v: 1 },
            conversationTurnOriginV1: { v: 1, channel: 'realtime_conversation', modality: 'voice' } } } as const;
        const calls = reads.map((_, index) => createSessionFixture({ id: `call-${index}`, serverId, active: false, seq: 3, createdAt: index + 1,
            metadata: { path: '/', host: 'h', ...buildVoiceTranscriptHistorySessionMetadata() } }));
        const words = (index: number, answered: boolean) => {
            const messages: Message[] = Array.from({ length: rowsPerCall }, (_, row) => ({
                kind: row === 0 && answered ? 'user-text' : 'agent-text', id: `row-${row}`, localId: null,
                get seq() { reads[index] += 1; return row + 1; },
                createdAt: row + 1, text: row === 0 ? 'Question' : 'Answer', meta,
            }));
            return createSessionMessagesFixture({
                isLoaded: true, messageIdsOldestFirst: messages.map(message => message.id),
                messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
            });
        };
        const idle = getVoiceSessionSnapshot();
        await act(async () => {
            setVoiceSessionSnapshot({ ...idle, status: 'connected' });
            storage.setState(state => ({
                sessions: { ...state.sessions, ...Object.fromEntries(calls.map(call => [call.id, call])) },
                sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [serverId]: {
                    ...state.sessionListRowsByServerId[serverId],
                    ...Object.fromEntries(calls.map(call => [call.id, buildSessionListRenderableFromSession(call)])),
                } },
                sessionMessages: Object.fromEntries(calls.map((call, index) => [call.id, words(index, index === 19)])),
            }));
        });
        const hook = await renderHook(() => useFinishedVoiceCall(true), {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={account.credentials}>{children}</InjectedAuthProvider>,
        });
        onTestFinished(hook.unmount);
        expect(hook.getCurrent()).toBe(false);
        await act(async () => setVoiceSessionSnapshot({ ...idle, status: 'disconnected' }));
        expect(hook.getCurrent()).toBe(true);
        const loadWords = (index: number, answered: boolean) => storage.setState(state => ({
            sessionMessages: { ...state.sessionMessages, [calls[index].id]: words(index, answered) },
        }));
        reads.fill(0);
        await act(async () => loadWords(0, false));
        expect(hook.getCurrent()).toBe(true);
        expect(reads.reduce((total, count) => total + count, 0)).toBe(rowsPerCall);
        await act(async () => loadWords(19, false));
        expect(hook.getCurrent()).toBe(false);
    });

    it('keeps setup available when the dismissal Artifact cannot be read', async () => {
        const platform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { ...platform, value: 'ios' });
        onTestFinished(() => { Object.defineProperty(Platform, 'OS', platform); });
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ featureToggles: { voice: true } }));
        onTestFinished(account.dispose);
        const request = account.request.getMockImplementation()!;
        account.request.mockImplementation(async (input, init) => new URL(String(input)).pathname.startsWith('/v1/artifacts')
            ? Response.json({ error: 'forbidden' }, { status: 403 }) : request(input, init));
        microphone.read.mockClear();
        const publish = vi.fn();
        const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}>
            <VoiceSetupBlockProjection layout="wide" publish={publish} />
        </InjectedAuthProvider>);
        onTestFinished(screen.unmount);
        await vi.waitFor(() => expect(microphone.read).toHaveBeenCalledTimes(1));
        expect(publish.mock.calls.some(([item]) => item?.id === 'setup:voice')).toBe(true);
        expect(account.writes).toHaveLength(0);
    });

    it('reuses its published block on unchanged renders and replaces it when layout changes', async () => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ featureToggles: { voice: true } }));
        onTestFinished(account.dispose);
        const hook = await renderHook(({ layout }: { layout: 'wide' | 'row' }) => useVoiceSetupBlock({ layout }), {
            initialProps: { layout: 'wide' },
            wrapper: ({ children }) => <InjectedAuthProvider credentials={account.credentials}>{children}</InjectedAuthProvider>,
        });
        onTestFinished(hook.unmount);
        const initial = hook.getCurrent();
        expect(initial?.id).toBe('setup:voice');
        // vi.spyOn returns the spy an earlier case installed, with this case's mount calls already
        // recorded; count only the unchanged render.
        const projection = vi.spyOn(conversationReadiness, 'projectVoiceConversationReadiness');
        projection.mockClear();
        await hook.rerender({ layout: 'wide' });
        const current = hook.getCurrent();
        expect(current, JSON.stringify(Object.keys(initial ?? {}).filter(key =>
            Reflect.get(initial!, key) !== Reflect.get(current!, key)))).toBe(initial);
        expect(projection).toHaveBeenCalledTimes(0);
        await hook.rerender({ layout: 'row' });
        expect(hook.getCurrent()).not.toBe(initial);
    });
});
