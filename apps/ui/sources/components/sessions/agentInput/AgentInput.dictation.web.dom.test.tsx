/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MachineLiveStreamRelayCapsV1Schema } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import type { TiptapEditorHTMLElement } from '@tiptap/core';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, expect, it, onTestFinished, vi } from 'vitest';

import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAnsweredMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createBrowserAudioRecorderMediaDevices, installBrowserAudioRecorderBoundary } from '@/dev/testkit/harness/browserAudioRecorder';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';
import { installAgentInputCommonModuleMocks } from './agentInputTestHelpers';

installAgentInputCommonModuleMocks({ reactNative: async () => await vi.importActual('react-native-web') });
vi.mock('@/components/ui/forms/MultiTextInput', async () => await import('@/components/ui/forms/MultiTextInput.web'));
vi.mock('expo-audio', async () => {
    const { loadExpoWebAudioRecorder } = await import('@/dev/testkit/harness/browserAudioRecorder');
    return {
        AudioModule: {
            AudioRecorderWeb: await loadExpoWebAudioRecorder(),
            setAudioModeAsync: async () => {},
            getRecordingPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
            requestRecordingPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
        },
        RecordingPresets: { HIGH_QUALITY: { web: { mimeType: 'audio/webm' } } },
    };
});

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const transcribe = vi.fn<(request: unknown) => unknown>();
const recording = new Blob(['spoken words'], { type: 'audio/webm' });
installSessionActionRpcBoundary(request => {
    if (request.method.endsWith('upload.init')) return { success: true, uploadId: 'dictation', chunkSizeBytes: 65536 };
    if (request.method.endsWith('upload.chunk') || request.method.endsWith('upload.abort')) return { success: true };
    if (request.method.endsWith('upload.finalize')) return { success: true, uploadId: 'dictation', path: '/tmp/dictation.webm', sizeBytes: recording.size, sha256: 'abc' };
    if (request.method.endsWith('stt.transcribe')) return transcribe(request.params);
    throw new Error(`Unexpected dictation RPC: ${request.method}`);
});

const recorderModule = await loadVitestModuleForNodeRequire(
    pathToFileURL(resolve('sources/voice/runtime/mic/NativeMicSession.ts')),
    () => import('@/voice/runtime/mic/NativeMicSession'),
);
afterAll(() => recorderModule.dispose());

const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { createMountedCurrentUiContextWrapper } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { storage } = await import('@/sync/domains/state/storage');
const { voiceSettingsParse } = await import('@/sync/domains/settings/voiceSettings');
const { normalizeVoiceSettingsLocalDelta } = await import('@/sync/domains/settings/voiceSettingsPersistence');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { resetRuntimeFetch, setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { t } = await import('@/text');
const { AgentInput } = await import('./AgentInput');
const { seedAndOpenNewSession } = await import('@/components/sessions/new/newSessionSeedComposer');
const { createNewSessionPromptStore } = await import('@/components/sessions/new/hooks/screenModel/newSessionPromptStore');
const { useNewSessionComposerDocument } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionComposerDocument');
const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');

async function restoreComposerAccount() {
    await home.reset();
    const serverUrl = 'https://dictation-composer.test';
    const accountId = 'composer-account';
    const serverId = await home.addHome({ name: 'Composer Home', serverUrl, serverIdentityId: 'composer-home', accountId, currentAccount: true });
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId };
    publishAppliedActiveServerSnapshot({ serverId, serverUrl, generation: 0 });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'composer-home' } },
        features: {
            voice: { enabled: true, happierVoice: { enabled: false } },
            machines: { enabled: true, liveStream: { enabled: true, directPeer: { enabled: false }, serverRouted: { enabled: true } } },
        },
    });
    features.capabilities.machines.liveStream.serverRouted = { disabledReason: null,
        caps: MachineLiveStreamRelayCapsV1Schema.parse({ maxBitrateBps: 64000, maxFramesPerSecond: 50,
            maxFrameBytes: 16000, maxDurationMs: 60000, maxTotalBytes: 1000000,
            maxConcurrentStreamsPerAccount: 2, maxConcurrentStreamsPerSocket: 1, maxConcurrentStreamsPerMachine: 1 }) };
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    home.answer(serverId, '/v1/kv/bulk', { body: { values: [] } });
    const machine = createAnsweredMachineFixture({ id: 'speech-machine', storageMode: 'plain', active: true, activeAt: Date.now() });
    const row = createPlainMachineRowFixture({ id: machine.id, accountId });
    home.answer(serverId, '/v1/machines', { body: [row] });
    home.answer(serverId, `/v1/machines/${row.id}`, { body: { machine: row } });
    home.answer(serverId, `/v1/machines/${row.id}/access`, { body: {
        machineId: row.id, custodian: row.access!.custodian, access: row.access, canManage: true,
        grants: [], ownDirectGrant: false, ownAccessSources: [],
    } });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId,
        credentials: (await TokenStorage.getCredentialsForServerUrl(serverUrl))!, request: (url, init) => home.request(url, init) });
    onTestFinished(() => connection.dispose());
    await home.selectHomes([serverId]);
    storage.setState({ settingsScope: scope, profileScope: scope, machines: { [machine.id]: machine }, machineListByServerId: { [serverId]: [machine] } });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    const state = storage.getState();
    state.applySettingsForScope(scope, {
        ...state.settings,
        experiments: true,
        featureToggles: { ...state.settings.featureToggles, voice: true, 'voice.daemonInference': true, 'voice.agent': true, 'execution.runs': true },
        ...normalizeVoiceSettingsLocalDelta({ voice: voiceSettingsParse({ providerId: 'off', executionMachine: { mode: 'fixed', machineId: machine.id },
            dictation: { sttBinding: 'explicit', stt: { provider: 'local_neural', localNeural: { execution: 'daemon' } } },
        }) }, state.settings),
    }, (state.settingsVersion ?? 0) + 1);
    home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: storage.getState().settings }, version: storage.getState().settingsVersion } });
    setRuntimeFetch(async (url, init) => String(url) === 'blob:dictation-composer' ? new Response('spoken words', { headers: { 'content-type': recording.type } }) : home.request(url, init));
    onTestFinished(resetRuntimeFetch);
    return { scope, Wrapper: await createMountedCurrentUiContextWrapper({ withModalProvider: true }) };
}

it.each([
    { name: 'Finish with active composition', ime: true, retry: false, padding: '' },
    { name: 'Retry with active composition', ime: true, retry: true, padding: '' },
    { name: 'Finish through a pending large edit', ime: false, retry: false, padding: 'x'.repeat(200_001) },
    { name: 'Finish without composition', ime: false, retry: false, padding: '' },
])('inserts a transcript in the web composer on $name and sends the visible draft', async ({ ime, retry, padding }) => {
    const rect = new DOMRect(0, 0, 1, 16);
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [rect] });
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => rect });
    vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: 'granted' }) } });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: createBrowserAudioRecorderMediaDevices() });
    onTestFinished(() => { Reflect.deleteProperty(navigator, 'permissions'); Reflect.deleteProperty(navigator, 'mediaDevices'); });
    onTestFinished(installBrowserStorageLockBoundary());
    if (!URL.createObjectURL) {
        Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: () => '' });
        Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: () => {} });
        onTestFinished(() => { Reflect.deleteProperty(URL, 'createObjectURL'); Reflect.deleteProperty(URL, 'revokeObjectURL'); });
    }
    const { restoreObjectURL } = installBrowserAudioRecorderBoundary({ uri: 'blob:dictation-composer' });
    onTestFinished(restoreObjectURL);
    transcribe.mockReset().mockResolvedValue({ ok: true, requestId: 'dictation', text: 'fresh words', language: 'en', modelPackId: null });
    if (retry) transcribe.mockRejectedValueOnce(new Error('speech service unavailable'));
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    await prepareSessionDraftPersistenceStorage();
    const { scope, Wrapper } = await restoreComposerAccount();
    const draftId = retry ? 'dictation-retry' : ime ? 'dictation-composition' : padding ? 'dictation-large' : 'dictation-plain';
    const initialPrompt = `Hello there!${padding}`;
    expect(seedAndOpenNewSession({
        seed: { prompt: initialPrompt }, scope, createDraftId: () => draftId,
        isCurrent: () => true, navigateToNewSession: () => {},
    }).kind).toBe('opened');
    const promptStore = createNewSessionPromptStore(readNewSessionDraftFromRepository({ scope, draftId })!.input);
    const persistedAttachments = [] as const;
    const composerAttachmentEntriesById = {};
    const canSubmitRef = { current: true };
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    onTestFinished(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); });
    const sent = vi.fn<(text: string) => void>();
    const committed = vi.fn<(text: string) => void>();
    function Composer() {
        const authoring = useNewSessionComposerDocument({
            draftId, draftScope: scope, promptStore, persistedAttachments, composerAttachmentEntriesById,
            scopeKey: scope.serverId, canSubmitRef, isSubmitting: false,
        });
        return <AgentInput composerRef={authoring.ref} voiceAffordance="dictation" value={promptStore}
            placeholder="Write a prompt" autocompleteKinds={[]} autocompleteSuggestions={async () => []}
            onDictationHandback={authoring.onDictationHandback}
            onComposerInputFlushRequestChange={authoring.onComposerInputFlushRequestChange}
            onChangeText={text => { committed(text); promptStore.setPrompt(text); }}
            onSend={options => sent(options?.inputTextOverride ?? promptStore.getPrompt())} />;
    }
    await act(async () => root.render(<Wrapper><Composer /></Wrapper>));
    const input = container.querySelector<TiptapEditorHTMLElement>('[data-happier-text-input]')!;
    const editor = input.editor!;
    const button = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    const mic = 'agent-input-dictation';
    const retryButton = 'agent-input-dictation-recovery-retry';
    const press = async (id: string) => {
        expect(button(id)).not.toBeNull();
        await act(async () => button(id).click());
    };

    await press(mic);
    await waitForHomeGovernance(() => expect(button(mic).getAttribute('aria-label')).toBe(t('voiceAssistant.endDictation')));
    if (retry) {
        await press(mic);
        await waitForHomeGovernance(() => {
            expect(button(retryButton)).not.toBeNull();
            expect(button(retryButton).getAttribute('aria-disabled')).not.toBe('true');
        });
    }
    await act(async () => {
        editor.view.focus();
        editor.commands.setTextSelection(7);
        if (ime) {
            input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
            editor.view.dispatch(editor.state.tr.insertText('ni '));
        } else if (padding) editor.view.dispatch(editor.state.tr.insertText('typed '));
    });
    await press(retry ? retryButton : mic);
    await waitForHomeGovernance(() => expect(transcribe).toHaveBeenCalledTimes(retry ? 2 : 1));

    const duringComposition = ime ? {
        displayed: input.textContent, committed: committed.mock.calls.length, focused: document.activeElement === input,
    } : undefined;
    if (ime) {
        await act(async () => {
            editor.view.dispatch(editor.state.tr.insertText('你', 7, 9));
            editor.commands.setTextSelection(9); // after committed marked text and its space
            input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
        });
    }

    const expected = `Hello ${ime ? '你 ' : padding ? 'typed ' : ''}fresh words there!${padding}`;
    const storedDraft = ime ? readNewSessionDraftFromRepository({ scope, draftId })?.input : undefined;
    const displayed = input.textContent;
    const caret = editor.state.selection.head - 1;
    await press('new-session-composer-send');
    expect({
        duringComposition, displayed: displayed?.slice(0, 40), storedDraft,
        sent: sent.mock.calls[0]?.[0].slice(0, 40), caret,
    }).toEqual({
        duringComposition: ime ? { displayed: 'Hello ni there!', committed: 0, focused: true } : undefined,
        displayed: expected.slice(0, 40), storedDraft: ime ? expected : undefined, sent: expected.slice(0, 40),
        caret: 'Hello '.length + (ime ? '你 '.length : padding ? 'typed '.length : 0) + 'fresh words '.length,
    });
    expect(displayed).toBe(expected);
    expect(sent.mock.calls).toEqual([[expected]]);
    expect(committed.mock.calls.filter(([text]) => text === expected)).toHaveLength(1);
    expect(document.activeElement).toBe(input);
});
