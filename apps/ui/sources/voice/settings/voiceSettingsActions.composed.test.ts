import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { SETTINGS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/settingsDeclarationActionIdsV1';
import { AccountSettingsStoredContentEnvelopeSchema } from '@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { refreshSavedSecretCatalog } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { getSavedSecretCatalogSnapshot } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import type { SpeechOptions } from 'expo-speech';
import { createVoiceSpeechOutputBoundary } from '@/dev/testkit/harness/voiceSpeechOutputBoundary';
import * as backgroundTasks from '@/utils/system/fireAndForget';

// Install the canonical transport boundary before the real Sync/Action graph.
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

afterEach(() => standardCleanup());
const speech = createVoiceSpeechOutputBoundary({ getAccount: async () => { throw new Error('Device speech must not request daemon speech'); } });
afterAll(() => speech.disposeAudioSession());
// Load the real composition after transport installation, outside the timed
// behavior window; cold graph transformation is not a speech operation.
const { createVoiceSettingsAccountTestHarness } = await import('./panels/voiceSettingsAccountTestHarness');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');

async function pressTtsSample(screen: Awaited<ReturnType<typeof renderScreen>>) {
    // Observe the real dispatched operation, preserving its original error sink.
    const dispatched = vi.spyOn(backgroundTasks, 'fireAndForget');
    try {
        await act(async () => {
            screen.findAllByTestId('settings.voice.local.testTts')[0]!.props.onPress();
            const operation = dispatched.mock.calls.find(([, options]) => options?.tag === 'LocalVoiceTtsGroup.testTts')?.[0];
            expect(operation).toBeInstanceOf(Promise);
            await operation;
        });
    } finally { dispatched.mockRestore(); }
}

describe('Voice declarations through the default Settings Action and Account persistence', () => {
    it.each(['plain', 'e2ee'] as const)('opens released Settings and publishes their Saved Secret through the shared Home harness (%s)', async mode => {
        const rawSettings = { secrets: [{ id: 'release-voice-account-key', name: 'Previous account key', kind: 'apiKey',
            encryptedValue: { _isSecretValue: true, value: 'synthetic-upgrade-value' }, createdAt: 1, updatedAt: 1 }] };
        const account = await createVoiceSettingsAccountTestHarness(settingsParse(rawSettings), { mode, rawSettings });
        onTestFinished(account.dispose);
        const persistedSettings = account.persistedRawSettings;
        if (persistedSettings === null) throw new Error('Expected persisted Account settings after migration');
        expect(persistedSettings.secrets).toBeUndefined();
        expect(account.resources).toMatchObject([{ entry: { name: mode === 'plain' ? 'Previous account key' : null, materialStatus: 'ready' } }]);
        await refreshSavedSecretCatalog(account.scope, { includeMaterial: false });
        expect(getSavedSecretCatalogSnapshot(account.scope)?.data).toMatchObject([{ name: 'Previous account key', materialStatus: 'ready' }]);
    });

    it('keeps an unacknowledged hosted mode out of Account settings even with agent approval waived', async () => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({
            voice: { providerId: 'local_conversation' },
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'settings.set': ['agent'] } },
        }));
        onTestFinished(account.dispose);
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: account.scope.serverId, expectedAccountId: account.scope.accountId };
        expect(await executor.execute('settings.set', { anchor: 'voiceConversations.mode', value: 'hosted' }, context))
            .toMatchObject({ ok: false });
        expect(account.persistedSettings.voice.providerId).toBe('local_conversation');
    });

    it.each([
        { anchor: 'voiceConversations.mode', value: 'hosted' },
        { anchor: 'voiceConversations.mode', value: 'external' },
        { anchor: 'voiceDictation.provider', value: 'hosted' },
    ])('asks before $anchor changes to $value and saves one Account acknowledgement', async ({ anchor, value }) => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ voice: { providerId: 'local_conversation' } }));
        onTestFinished(account.dispose);
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        onTestFinished(() => { confirm.mockRestore(); });
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, serverId: account.scope.serverId, expectedAccountId: account.scope.accountId };
        const set = () => executor.execute(SETTINGS_SET_ACTION_ID_V1, { anchor, value }, context);
        expect(await set()).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(account.writes).toHaveLength(0);
        expect(await set()).toMatchObject({ ok: true });
        expect(account.persistedSettings.voice.privacy.hostedProcessingAcceptedV1).toBe(true);
        expect(account.writes).toHaveLength(1);
        expect(await executor.execute(SETTINGS_SET_ACTION_ID_V1, { anchor: 'voiceDictation.sttBinding', value: 'hosted' }, context))
            .toMatchObject({ ok: true });
        expect(confirm).toHaveBeenCalledTimes(2);
    });

    it('preserves a canceled hosted disclosure through the mounted Voice editor Action', async () => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ voice: { providerId: 'local_conversation' } }));
        onTestFinished(account.dispose);
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        onTestFinished(() => { confirm.mockRestore(); });
        const before = account.persistedSettings.voice;
        const next = { ...before, dictation: { ...before.dictation, sttBinding: 'hosted' as const } };
        const executor = createDefaultActionExecutor({ voiceSettingsEdit: { before, next, isLanguageOwnerCurrent: () => true } });
        const context = { surface: 'ui' as const, serverId: account.scope.serverId, expectedAccountId: account.scope.accountId };
        expect(await executor.execute(SETTINGS_SET_ACTION_ID_V1, { anchor: 'voiceConversations.edit', value: null }, context))
            .toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(account.writes).toHaveLength(0);
    });

    it.each(['conversation', 'dictation'] as const)('gates a retained hosted %s before Home receives a lease request', async (purpose) => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ voice: { dictation: { sttBinding: 'hosted' } } }));
        onTestFinished(account.dispose);
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        onTestFinished(() => { confirm.mockRestore(); });
        const request = account.request.getMockImplementation()!;
        const minted: unknown[] = [];
        account.request.mockImplementation(async (input, init) => {
            if (new URL(String(input)).pathname !== '/v1/voice/token') return request(input, init);
            expect(account.persistedSettings.voice.privacy.hostedProcessingAcceptedV1).toBe(true);
            minted.push(JSON.parse(String(init?.body)));
            return Response.json({ allowed: false, reason: 'voice_daily_cap_reached' }, { status: 403 });
        });
        const { createBundledHostedConversationService } = await import('@/voice/registry/bundledConversationRuntimeHost');
        const start = () => createBundledHostedConversationService({ purpose, signal: new AbortController().signal,
            isCurrent: () => true }).start({ sessionId: null });
        expect(await start()).toMatchObject({ allowed: false, reason: 'voice_hosted_processing_disclosure_required' });
        expect(minted).toHaveLength(0);
        expect(await start()).toMatchObject({ allowed: false, reason: 'voice_daily_cap_reached' });
        expect(minted).toEqual([{ purpose }]);
    });

    it('gates retained External Realtime before the provider preflight', async () => {
        const { BUNDLED_FIRST_PARTY_VOICE_CONTRIBUTIONS } = await import('@/voice/registry/generatedBundledVoiceEntries');
        const entry = BUNDLED_FIRST_PARTY_VOICE_CONTRIBUTIONS.find(candidate =>
            candidate.pluginId === 'happier.voice.openai' && candidate.declaration.kind === 'conversation');
        if (!entry || entry.declaration.kind !== 'conversation') throw new Error('Missing External Realtime test provider');
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ voice: { providerId: entry.providerId,
            providers: { [entry.providerId]: { schemaVersion: 1, config: {} } } } }));
        onTestFinished(account.dispose);
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        onTestFinished(() => { confirm.mockRestore(); });
        const { createBundledConversationRuntimeHostLease } = await import('@/voice/registry/bundledConversationRuntimeHost');
        const { createExternalProtocol } = await import('@/voice/registry/externalVoiceProviderActivation');
        const lease = createBundledConversationRuntimeHostLease();
        onTestFinished(() => lease.revoke());
        // The plugin entry is the outbound provider boundary; the adapter, scope and Account write are real.
        const providerPreflight = vi.fn(async () => {
            expect(account.persistedSettings.voice.privacy.hostedProcessingAcceptedV1).toBe(true);
            return { kind: 'ready' as const };
        });
        const protocol = createExternalProtocol(lease.host, entry.providerId, 'web', entry.declaration, {
            preflight: providerPreflight,
            prepare: async () => ({ kind: 'prepared', session: { config: {}, safeMetadata: null } }),
            decodeControl: () => [], encodeTurnControl: () => null,
        });
        const preflight = () => protocol.preflight!({ controlSessionId: 'external-disclosure', attemptId: 1,
            request: {}, signal: new AbortController().signal });
        expect(await preflight()).toMatchObject({ kind: 'declined', code: 'voice_hosted_processing_disclosure_required' });
        expect(providerPreflight).toHaveBeenCalledTimes(0);
        expect(await preflight()).toMatchObject({ kind: 'ready' });
        expect(providerPreflight).toHaveBeenCalledTimes(1);
    });

    it('keeps the reply language live in both directions and binds every writable Account Voice declaration', async () => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({
            voice: { providerId: 'local_conversation' },
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'settings.set': ['agent'] } },
        }));
        onTestFinished(account.dispose);
        const { VoiceConversationLanguageSection } = await import('./panels/VoiceConversationLanguageSection');
        const { useVoiceSettingsMutable } = await import('./useVoiceSettingsMutable');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { getSettingsPageDeclarations } = await import('@/components/settings/catalog/settingsPageDeclarations');
        function Language() {
            const [voice, setVoice] = useVoiceSettingsMutable();
            return React.createElement(VoiceConversationLanguageSection, { voice, setVoice });
        }
        const screen = await renderScreen(React.createElement(Language));
        onTestFinished(() => screen.unmount());
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: account.scope.serverId, expectedAccountId: account.scope.accountId };
        const anchor = 'voiceConversations.assistantLanguage';
        const writesBefore = account.writes.length;
        await act(async () => {
            expect(await executor.execute('settings.set', { anchor, value: 'fr-FR' }, context)).toMatchObject({ ok: true });
        });
        expect(screen.tree.root.findByType(DropdownMenu).props.selectedId).toBe('fr-FR');
        expect(account.persistedSettings.voice.assistantLanguage).toBe('fr-FR');
        await act(async () => {
            screen.tree.root.findByType(DropdownMenu).props.onSelect('de-DE');
            await vi.waitFor(() => expect(account.persistedSettings.voice.assistantLanguage).toBe('de-DE'));
        });
        expect(await executor.execute('settings.get', { anchor }, context)).toMatchObject({ ok: true, result: { value: 'de-DE' } });
        expect(account.writes).toHaveLength(writesBefore + 2);
        const pages = getSettingsPageDeclarations(undefined, account.settings).filter(page => page.pageId.startsWith('voice'));
        for (const pageId of new Set(pages.map(page => page.pageId))) {
            const listed = await executor.execute('settings.list', { pageId }, context);
            expect(listed.ok).toBe(true);
            if (!listed.ok) throw new Error('Missing Voice descriptors');
            const { items } = SettingsDeclarationActionOutputSchemasV1['settings.list'].parse(listed.result);
            for (const ref of pages.filter(page => page.pageId === pageId).flatMap(page => Object.values(page.settings))) {
                if (ref.storage?.access !== 'read_write' || ref.storage.scope !== 'account') continue;
                expect(items.find(item => item.anchor === ref.anchor), ref.anchor)
                    .toMatchObject({ readable: true, writable: true });
            }
        }
        expect(account.writes).toHaveLength(writesBefore + 2);
    });

    it('selects native and Provider-bound role models through canonical settings Actions', async () => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({
            voice: { providerId: 'local_conversation' },
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'settings.set': ['agent'] } },
        }));
        onTestFinished(account.dispose);
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: account.scope.serverId, expectedAccountId: account.scope.accountId };
        const { readLocalConversationVoiceSettings } = await import('@/sync/domains/settings/voiceSettings');
        for (const role of ['chat', 'commit'] as const) {
            for (const selection of [
                { agentTargetKey: 'agent:claude', providerConnectionId: null, modelId: 'native-model' },
                { agentTargetKey: 'agent:claude', providerConnectionId: 'voice-provider', modelId: 'chosen-model' },
                { kind: 'team_credential_provider_model', resourceId: 'voice-resource', teamId: 'voice-team',
                    expectedResourceRevision: 1, agentTargetKey: 'agent:claude', modelId: 'team-model', deliveryMode: 'brokered' },
            ]) {
                const value = { source: 'custom', model: selection };
                const anchor = `voiceConversations.${role}ModelId`;
                expect(await executor.execute('settings.set', { anchor, value }, context)).toMatchObject({ ok: true });
                expect(readLocalConversationVoiceSettings(account.persistedSettings.voice).agent[`${role}ModelSelection`]).toEqual(selection);
                expect(await executor.execute('settings.get', { anchor }, context)).toMatchObject({ ok: true, result: { value } });
            }
        }
    });
    it('retains a saved Voice binding across predecessor ingress without a write on load', async () => {
        const { normalizeVoiceSettingsServerDelta } = await import('@/sync/domains/settings/voiceSettingsPersistence');
        const { readLocalConversationVoiceSettings } = await import('@/sync/domains/settings/voiceSettings');
        const connectedServices = { v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'voice-pool' },
        } };
        const saved = settingsParse({ voice: { providerId: 'local_conversation',
            providers: { local_conversation: { schemaVersion: 1, config: { agent: { connectedServices } } } } },
        });
        // Construct a predecessor adapter write that omits the new optional choice.
        const predecessor = settingsParse({ voice: { providerId: 'local_conversation' } });
        const raw = { ...normalizeVoiceSettingsServerDelta(saved), voice: {
            providerId: 'local_conversation', adapters: {
                local_conversation: readLocalConversationVoiceSettings(predecessor.voice),
            },
        } };
        const account = await createVoiceSettingsAccountTestHarness(saved, { mode: 'plain', rawSettings: raw });
        onTestFinished(account.dispose);
        const { syncSettings } = await import('@/sync/engine/settings/syncSettings');
        await syncSettings({ credentials: account.credentials, encryption: account.encryption,
            settingsScope: account.scope, pendingSettings: {}, clearPendingSettings: () => {} });
        expect(readLocalConversationVoiceSettings(account.settings.voice).agent.connectedServices).toEqual(connectedServices);
        expect(account.writes).toHaveLength(0);
        await syncSettings({ credentials: account.credentials, encryption: account.encryption,
            settingsScope: account.scope, pendingSettings: { analyticsOptOut: true }, clearPendingSettings: () => {} });
        expect(account.writes).toHaveLength(1);
        expect(readLocalConversationVoiceSettings(account.persistedSettings.voice).agent.connectedServices).toEqual(connectedServices);
    });

    it.each(['plain', 'e2ee'] as const)('persists Local Voice connected selections without automatic follow-up writes (%s)', async (mode) => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({
            actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'settings.set': ['agent'] } },
            voice: { providerId: 'local_conversation' },
        }), { mode });
        onTestFinished(account.dispose);
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: account.scope.serverId, expectedAccountId: account.scope.accountId };
        const anchor = 'voiceConversations.connectedServices';
        expect(await executor.execute('settings.get', { anchor }, context)).toMatchObject({ ok: true, result: { unset: true } });
        for (const value of [{ v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'voice-pool' },
        } }, null]) {
            const writesBeforeSave = account.writes.length;
            expect(await executor.execute('settings.set', { anchor, value }, context)).toMatchObject({ ok: true });
            expect(account.writes).toHaveLength(writesBeforeSave + 1);
            const { syncSettings } = await import('@/sync/engine/settings/syncSettings');
            await syncSettings({ credentials: account.credentials, encryption: account.encryption,
                settingsScope: account.scope, pendingSettings: {}, clearPendingSettings: () => {} });
            expect(account.writes).toHaveLength(writesBeforeSave + 1);
            expect(await executor.execute('settings.get', { anchor }, context)).toMatchObject({ ok: true, result: { value } });
            const { readLocalConversationVoiceSettings } = await import('@/sync/domains/settings/voiceSettings');
            expect(readLocalConversationVoiceSettings(account.persistedSettings.voice).agent.connectedServices).toEqual(value);
        }
    });

    it('reads History through the default Settings Action without mounting Privacy', async () => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ voice: { providerId: 'local_conversation' } }));
        onTestFinished(account.dispose);
        const request = account.request.getMockImplementation()!;
        const activeSessions = createDeferred<Response>();
        const emptyPage = () => Response.json({ sessions: [], nextCursor: null, hasNext: false });
        account.request.mockImplementation(async (input, init) => {
            const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
            if (path === '/v2/sessions') return activeSessions.promise;
            if (path === '/v2/sessions/archived') return emptyPage();
            return request(input, init);
        });
        const { getDefaultVoiceHistoryConsumer } = await import('@/voice/history/defaultVoiceHistoryConsumer');
        const executor = createDefaultActionExecutor();
        const inspect = () => executor.execute('settings.invoke', { anchor: 'voicePrivacy.voiceHistory' }, {
            surface: 'ui', authority: 'present_user', serverId: account.scope.serverId, expectedAccountId: account.scope.accountId,
            presentUserConfirmation: { actionId: 'settings.invoke' },
        });
        try {
            await expect(inspect()).resolves.toMatchObject({
                ok: true, result: { status: 'unavailable', reason: 'voice_history_loading' },
            });
        } finally {
            activeSessions.resolve(emptyPage());
        }
        await vi.waitFor(() => expect(getDefaultVoiceHistoryConsumer().getReadState()).toBe('ready'));
        await expect(inspect()).resolves.toMatchObject({ ok: true, result: { status: 'completed', value: { rows: [] } } });
        expect(account.writes).toHaveLength(0);
    });

    it('VI-LIFE lifetime is one Account preference through agent Settings Actions', async () => {
        const released = { actionsSettingsV1: {
            v: 1, actions: {}, approvalWaivedSurfaces: { 'settings.set': ['agent'] },
        }, voice: { providerId: 'local_conversation', privacy: { shareToolNames: false },
            providers: { local_conversation: { schemaVersion: 1, config: {
                agent: { rootSessionPolicy: 'keep_warm', maxWarmRoots: 5, idleTtlSeconds: 900 },
            } } },
        } };
        const account = await createVoiceSettingsAccountTestHarness(settingsParse(released), { rawSettings: released });
        onTestFinished(account.dispose);
        const executor = createDefaultActionExecutor();
        const context = { surface: 'agent' as const, authority: 'account_automation' as const,
            serverId: account.scope.serverId, expectedAccountId: account.scope.accountId };
        const anchor = 'voiceConversations.rootSessionPolicy';
        expect(await executor.execute('settings.get', { anchor }, context)).toMatchObject({
            ok: true, result: { value: 'continue' },
        });
        expect(await executor.execute('settings.set', { anchor, value: 'new' }, context)).toMatchObject({ ok: true });
        expect(await executor.execute('settings.get', { anchor }, context)).toMatchObject({
            ok: true, result: { value: 'new' },
        });
        const { readLocalConversationVoiceSettings } = await import('@/sync/domains/settings/voiceSettings');
        expect(readLocalConversationVoiceSettings(account.persistedSettings.voice).agent).toMatchObject({
            rootSessionPolicy: 'new', idleTtlSeconds: 900,
        });
        expect(account.persistedSettings.voice.privacy.shareToolNames).toBe(false);
        // Released shapes are accepted on read, never offered as current writes.
        expect(await executor.execute('settings.set', { anchor, value: 'keep_warm' }, context)).toMatchObject({ ok: false });
        // The retired pool is not another person/agent-editable lifetime control.
        expect(await executor.execute('settings.set', {
            anchor: 'voiceConversations.maxWarmRoots', value: 6,
        }, context)).toMatchObject({ ok: false });
    });
    it('persists the person-controlled Voice approval preference without replacing unrelated values', async () => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ actionsSettingsV1: {
            v: 1, actions: {}, approvalWaivedSurfaces: { 'settings.set': ['voice'] },
        }, voice: {
            assistantLanguage: 'fr', privacy: { shareToolNames: false },
        } }));
        onTestFinished(account.dispose);
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            serverId: account.scope.serverId, expectedAccountId: account.scope.accountId };
        const anchor = 'voiceConversations.canApproveRequests';
        expect(await executor.execute('settings.get', { anchor }, context)).toMatchObject({
            ok: true, result: { value: true },
        });
        expect(await executor.execute('settings.set', { anchor, value: false }, context)).toMatchObject({ ok: true });
        expect(account.persistedSettings.voice).toMatchObject({ canApproveRequests: false,
            assistantLanguage: 'fr', privacy: { shareToolNames: false } });
        account.replaceVoice({ ...account.settings.voice, assistantLanguage: 'de' });
        const before = account.persistedSettings;
        const writes = account.writes.length;
        expect(await executor.execute('settings.set', { anchor, value: 'false' }, context)).toMatchObject({ ok: false });
        expect(account.writes).toHaveLength(writes);
        expect(account.persistedSettings).toEqual(before);
        // Surface defaults are user-changeable: the explicit Voice-surface waiver admits this write.
        expect(await executor.execute('settings.set', { anchor, value: true }, {
            ...context, surface: 'voice', authority: 'account_automation',
        })).toMatchObject({ ok: true });
        expect(account.persistedSettings.voice).toMatchObject({ canApproveRequests: true,
            assistantLanguage: 'de', privacy: { shareToolNames: false } });
    });
    it('does not prime the browser audio graph for a refused TTS sample', async () => {
        speech.reset();
        const platform = speech.platform.value;
        speech.platform.value = 'web';
        onTestFinished(() => { speech.platform.value = platform; vi.unstubAllGlobals(); });
        const { resetWebAudioContextForTests } = await import('@/voice/output/webAudioContext');
        resetWebAudioContextForTests();
        onTestFinished(resetWebAudioContextForTests);
        const createContext = vi.fn();
        const start = vi.fn();
        vi.stubGlobal('AudioContext', class {
            constructor() { createContext(); }
            resume() {}
            createBuffer() { return {}; }
            createBufferSource() { return { connect() {}, disconnect() {}, start }; }
        });
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ voice: { providerId: 'local_conversation' },
            actionsSettingsV1: { v: 1, actions: { 'settings.invoke': { disabledSurfaces: ['ui'] } } } }));
        onTestFinished(account.dispose);
        const { readLocalConversationVoiceSettings } = await import('@/sync/domains/settings/voiceSettings');
        const { LocalVoiceTtsGroup } = await import('./panels/localTts/LocalVoiceTtsGroup');
        const cfg = readLocalConversationVoiceSettings(account.settings.voice);
        const screen = await renderScreen(React.createElement(LocalVoiceTtsGroup, { cfgTts: cfg.tts,
            voice: account.settings.voice, setVoice: () => {}, setTts: () => {}, networkTimeoutMs: cfg.networkTimeoutMs }));
        onTestFinished(screen.unmount);
        await pressTtsSample(screen);
        expect(screen.findAllByTestId('settings.voice.local.testTts')[0]!.props.disabled).toBe(false);
        expect(createContext).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
    });
    it('refuses the mounted local TTS sample without audio while an adjacent Voice setting remains writable', async () => {
        speech.reset();
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ voice: { providerId: 'local_conversation',
            providers: { local_conversation: { schemaVersion: 1, config: { tts: { provider: 'device' } } } } },
            actionsSettingsV1: { v: 1, actions: { 'settings.invoke': { disabledSurfaces: ['ui'] } } } }));
        onTestFinished(account.dispose);
        const { readLocalConversationVoiceSettings } = await import('@/sync/domains/settings/voiceSettings');
        const { LocalVoiceTtsGroup } = await import('./panels/localTts/LocalVoiceTtsGroup');
        const cfg = readLocalConversationVoiceSettings(account.settings.voice);
        const screen = await renderScreen(React.createElement(LocalVoiceTtsGroup, { cfgTts: cfg.tts,
            voice: account.settings.voice, setVoice: () => {}, setTts: () => {}, networkTimeoutMs: cfg.networkTimeoutMs }));
        onTestFinished(screen.unmount);
        await pressTtsSample(screen);
        expect(screen.findByTestId('settings.voice.local.testTts')?.props.disabled).toBe(false);
        expect(speech.expoSpeechSpeak).not.toHaveBeenCalled();
        expect(speech.nativeSynthesize).not.toHaveBeenCalled();
        expect(speech.encodedAudio.start).not.toHaveBeenCalled();
        expect(account.writes).toHaveLength(0);
        expect(await createDefaultActionExecutor().execute('settings.set', { anchor: 'voicePrivacy.recentMessagesCount', value: 9 }, {
            surface: 'ui', authority: 'present_user', serverId: account.scope.serverId, expectedAccountId: account.scope.accountId,
        })).toMatchObject({ ok: true });
        expect(account.persistedSettings.voice.privacy.recentMessagesCount).toBe(9);
        account.replaceSettings(settingsParse({ ...account.settings, actionsSettingsV1: { v: 1, actions: {} } }));
        speech.expoSpeechSpeak.mockImplementation((_text, options) => options.onDone?.());
        await pressTtsSample(screen);
        expect(speech.expoSpeechSpeak).toHaveBeenCalledOnce();
        expect(screen.findAllByTestId('settings.voice.local.testTts')[0]!.props.disabled).toBe(false);
    });
    it('lists and retries the selected local-neural voice catalog for Agents without starting playback', async () => {
        const { filesystem } = speech.reset();
        const { parseModelPackManifest } = await import('@happier-dev/protocol/modelPacks/manifest');
        const packId = 'settings-catalog-kokoro';
        const manifest = parseModelPackManifest({ packId, kind: 'tts_sherpa', model: 'kokoro', version: '1', frontend: { lang: 'en' },
            voices: [{ id: 'am_adam', title: 'Adam', sid: 0 }], defaultVoiceId: 'am_adam',
            files: [{ path: 'model.onnx', url: 'https://example.test/model.onnx', sha256: 'a'.repeat(64), sizeBytes: 1 }] });
        filesystem.files.set(`${filesystem.root}/${packId}/pack.json`, new TextEncoder().encode(JSON.stringify({ manifest })));
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ voice: { providerId: 'local_conversation',
            providers: { local_conversation: { schemaVersion: 1, config: { tts: { provider: 'local_neural',
                localNeural: { execution: 'device', assetId: packId } } } } } } }));
        onTestFinished(account.dispose);
        const executor = createDefaultActionExecutor();
        for (const anchor of ['voiceConversations.ttsCatalog', 'voiceConversations.ttsCatalogRetry']) {
            const result = await executor.execute('settings.invoke', { anchor }, {
                surface: 'agent', authority: 'account_automation', serverId: account.scope.serverId, expectedAccountId: account.scope.accountId,
            });
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'completed', value: { rows: [{ id: 'am_adam', name: 'Adam' }] } } });
        }
        expect(speech.nativeSynthesize).not.toHaveBeenCalled();
        expect(speech.encodedAudio.start).not.toHaveBeenCalled();
        expect(account.writes).toHaveLength(0);
    });
    it('admits web catalog Stop through the existing local-neural Settings Action', async () => {
        const previousPlatform = speech.platform.value;
        speech.platform.value = 'web';
        onTestFinished(() => { speech.platform.value = previousPlatform; });
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ voice: { providerId: 'local_conversation' } }));
        onTestFinished(account.dispose);
        const { localNeuralTtsPreviewController } = await import('./panels/localTts/providers/localNeural/previewLocalNeuralTts');
        const preview = localNeuralTtsPreviewController.begin('af_maple');
        onTestFinished(() => preview.finish());
        const result = await createDefaultActionExecutor().execute('settings.invoke', { anchor: 'voiceConversations.ttsPreviewStop' }, {
            surface: 'ui', authority: 'present_user', serverId: account.scope.serverId, expectedAccountId: account.scope.accountId,
        });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'completed', value: { stopped: true } } });
        expect(localNeuralTtsPreviewController.read()).toBeNull();
        expect(account.writes).toHaveLength(0);
    });
    it('cancels Device Test through settings.invoke and releases its playback lease', async () => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ voice: { providerId: 'local_conversation',
            providers: { local_conversation: { schemaVersion: 1, config: { tts: { provider: 'device' } } } } } }));
        onTestFinished(account.dispose);
        const entered = createDeferred<SpeechOptions>();
        speech.expoSpeechSpeak.mockReset().mockImplementation((_text, options) => entered.resolve(options));
        speech.expoSpeechStop.mockReset();
        const controller = new AbortController();
        const pending = createDefaultActionExecutor().execute('settings.invoke', { anchor: 'voiceConversations.testTts' }, {
            surface: 'ui', authority: 'present_user', serverId: account.scope.serverId, expectedAccountId: account.scope.accountId,
            presentUserConfirmation: { actionId: 'settings.invoke' }, signal: controller.signal,
        });
        let playback: SpeechOptions | undefined;
        // Always release the held OS operation if the deciding assertion fails.
        try {
            playback = await Promise.race([entered.promise, pending.then(result => {
                throw new Error('Device sample settled before playback: ' + JSON.stringify(result));
            })]);
            expect(speech.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(1);
            controller.abort();
            expect(speech.expoSpeechStop).toHaveBeenCalledOnce();
            await pending;
            expect(speech.getAudioSessionCoordinator().getSnapshot().leaseCount).toBe(0);
            expect(account.writes).toHaveLength(0);
        } finally {
            playback?.onDone?.();
            await pending;
        }
    });
    it('persists a nested Voice edit, preserves unrelated preferences, and refuses invalid writes', async () => {
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ voice: {
            providerId: 'local_conversation', assistantLanguage: 'fr', privacy: { shareToolNames: false },
        } }));
        onTestFinished(account.dispose);
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            serverId: account.scope.serverId, expectedAccountId: account.scope.accountId };
        const execute = (anchor: string, value: unknown) => executor.execute('settings.set', { anchor, value }, context);
        const changed = await execute('voicePrivacy.recentMessagesCount', 7);
        expect(changed, JSON.stringify(changed)).toMatchObject({ ok: true,
            result: { anchor: 'voicePrivacy.recentMessagesCount', value: 7 } });
        if (!changed.ok) throw new Error('Settings Action failed');
        expect(SettingsDeclarationActionOutputSchemasV1['settings.set'].parse(changed.result))
            .toMatchObject({ anchor: 'voicePrivacy.recentMessagesCount', value: 7 });
        expect(account.persistedSettings.voice).toMatchObject({ assistantLanguage: 'fr',
            privacy: { recentMessagesCount: 7, shareToolNames: false } });
        for (const write of account.writes) {
            if (!write || typeof write !== 'object' || !('content' in write)) throw new Error('Missing Settings envelope');
            expect(AccountSettingsStoredContentEnvelopeSchema.parse(write.content).t).toBe('plain');
        }
        expect(account.writes.length).toBeGreaterThan(0);
        const before = account.persistedSettings;
        const writeCount = account.writes.length;
        expect(await execute('voicePrivacy.recentMessagesCount', -1)).toMatchObject({ ok: false });
        // A missing declaration is the mis-wiring vector: it must neither
        // resolve an arbitrary JSON path nor mutate the persisted Account.
        expect(await execute('voicePrivacy.unregisteredField', 8)).toMatchObject({ ok: false });
        expect(account.writes).toHaveLength(writeCount);
        expect(account.persistedSettings).toEqual(before);
        expect(await executor.execute('settings.get', { anchor: 'voicePrivacy.recentMessagesCount' }, context))
            .toMatchObject({ ok: true, result: { anchor: 'voicePrivacy.recentMessagesCount', value: 7 } });
    });
});
