import React from 'react';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act } from 'react-test-renderer';
import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';
import { AccountSettingsV2UpdateRequestSchema, createActionExecutor } from '@happier-dev/protocol';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { createFeatureDecision } from '@happier-dev/protocol/features/decision';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import type { RpcHandler, RpcHandlerMap } from '../../../../../cli/src/api/rpc/types';
import { configuration } from '../../../../../cli/src/configuration';
import { updateMachineRegistration } from '../../../../../cli/src/daemon/machineIdentity/machineRegistrationStore';
import { createCliTerminalClientActionExecutor } from '../../../../../cli/src/session/actions/cliActionDeps/terminalClientActions';
import { createCliSettingsActionDeps } from '../../../../../cli/src/session/actions/cliActionDeps/settings';
import { createAccountEncryptionCurrentnessFixture } from '../../../../../cli/src/testkit/backends/sessionFixtures';
import { createUnavailableActionTransportDeps } from '../../../../../cli/src/testkit/actionTransportDeps';
import { createDaemonArchivePluginChangePreparer } from '../../../../../cli/src/plugins/daemon/archiveChangePreparer';
import { createDaemonPluginChangeService } from '../../../../../cli/src/plugins/daemon/changeService';
import { readCurrentDaemonPluginCatalog } from '../../../../../cli/src/plugins/daemon/currentCatalog';
import { packLocalPlugin } from '../../../../../cli/src/plugins/packaging/pack';
import { resolveExecutablePluginRuntimeRegistry } from '../../../../../cli/src/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createPluginReloadController } from '../../../../../cli/src/plugins/runtime/reload/controller';
import { createDaemonPluginRegistryRuntimeLifecycle } from '../../../../../cli/src/plugins/runtime/reload/registryRuntimeLifecycle';
import { createPluginRegistryStateStore } from '../../../../../cli/src/plugins/store/registry/currentState';
import { registerDaemonContributionRegistryProjectionHandler } from '../../../../../cli/src/rpc/handlers/daemonContributionRegistryProjection';

import { reconcileAppShellProjectedClientExecutables, unloadAppShellProjectedClientExecutables } from '@/components/appShell/plugins/appShellClientExecutableActivation';
import { createPluginUiExecutableModuleHost } from '@/components/plugins/reactNative/executableModuleHost';
import { PluginSettingTextField } from '@/components/settings/plugins/detail/PluginDetailGenericSettingsSection';
import { PluginSettingSelectField, PluginSettingSwitchField } from '@/components/settings/plugins/detail/PluginSettingChoiceFields';
import { resolveVoiceStartAdmission } from '@/components/voice/surface/resolveVoiceStartAdmission';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { resolveVoiceSettingsRecoveryTarget } from '@/voice/settings/voiceSettingsRouteFocus';
import { normalizeVoiceSettingsLocalDelta, projectVoiceSettingsServerDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import { settingsParse } from '@/sync/domains/settings/settings';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { VoiceProviderProcessingDisclosureSection } from './VoiceProviderProcessingDisclosureSection';
import { renderScreen } from '@/dev/testkit';
import { normalizePluginUiProjection } from '@/sync/domains/plugins/ui/projection';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { VoiceProviderSection, useVoiceConversationsReadinessModel } from './VoiceProviderSection';

it('edits an installed Voice provider from its declaration before its executable starts', async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), 'S381-settings-'));
    const happyHomeDir = join(temporaryRoot, 'home');
    const archivePath = join(temporaryRoot, 'voice.tgz');
    const reloadController = createPluginReloadController({ happyHomeDir });
    const runtimeLifecycle = createDaemonPluginRegistryRuntimeLifecycle({ happyHomeDir, reloadController });
    const executableHost = createPluginUiExecutableModuleHost();
    onTestFinished(async () => {
        vi.restoreAllMocks();
        await unloadAppShellProjectedClientExecutables(executableHost);
        await rm(temporaryRoot, { recursive: true, force: true });
    });

    const fixture = fileURLToPath(new URL(
        '../../../../../cli/src/plugins/testkit/fixtures/packed-external-voice-provider/',
        import.meta.url,
    ));
    const locator = join(temporaryRoot, 'source');
    await cp(fixture, locator, { recursive: true });
    const manifestPath = join(locator, '.happier-plugin/plugin.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    const [conversation] = manifest.contributes.voiceProviders;
    // Use the fixture's real client, with a declaration that requires configuration
    // but no credential or detached Agent session to admit a Start.
    const settings = conversation.settings;
    const provider = { ...conversation };
    delete provider.credentials;
    delete provider.execution;
    manifest.contributes.voiceProviders[0] = {
        ...provider,
        settings: {
            schemaVersion: settings.schemaVersion,
            fields: [
                ...settings.fields,
                { id: 'address', title: 'WebSocket address', schema: { type: 'string' }, default: '', presentation: { control: 'text' } },
                { id: 'input.level', title: 'Input level', schema: { type: 'number', minimum: 0, maximum: 10 }, default: 1, presentation: { control: 'number' } },
            ],
            readiness: [{ kind: 'setting_nonempty', settingId: 'address' }],
            privacyDisclosure: 'Microphone audio goes to the configured endpoint.',
            privacyFacts: {
                audioDestination: 'The WebSocket address you set',
                processor: 'Your configured service',
                retention: 'No recordings are kept',
            },
        },
    };
    await writeFile(manifestPath, JSON.stringify(manifest));
    const packed = await packLocalPlugin({ locator, outPath: archivePath });
    if (!packed.ok) throw new Error(packed.diagnostics.map(({ message }) => message).join('\n'));
    const store = createPluginRegistryStateStore({ happyHomeDir, runtimeLifecycle });
    await store.initialize();
    const prepareArchive = createDaemonArchivePluginChangePreparer({ happyHomeDir, runtimeLifecycle });
    const changes = createDaemonPluginChangeService({
        prepare: (request, signal) => prepareArchive(request, { signal }),
    });
    const requested = await changes.requestPluginChange({ kind: 'installArchive', locator: archivePath });
    if (requested.kind !== 'reviewRequired') throw new Error(JSON.stringify(requested));
    const committed = await changes.decidePluginChange({
        pendingChangeId: requested.pendingChangeId,
        decision: 'installAndTrust',
    });
    expect(committed).toMatchObject({ kind: 'committed', appliedGeneration: expect.any(String) });

    const handlers: RpcHandlerMap = new Map();
    registerDaemonContributionRegistryProjectionHandler({
        registerHandler(method: string, handler: RpcHandler) { handlers.set(method, handler); },
    }, {
        resolveRuntimeRegistry: async () => reloadController.getState().activeRegistry
            ?? await resolveExecutablePluginRuntimeRegistry({ happyHomeDir }),
        resolveInstalledPackages: () => readCurrentDaemonPluginCatalog({ happyHomeDir, reloadController }),
        resolveGeneration: async () => reloadController.getState().generation,
        resolveReactNativeBundlesFeatureDecision: async () => createFeatureDecision({
            featureId: 'plugins.ui.reactNativeBundles', state: 'enabled', blockedBy: null, blockerCode: 'none', diagnostics: [], evaluatedAt: 0, scope: { scopeKind: 'runtime' },
        }),
        reactNativeHostRuntime: { platform: 'web', channel: 'internal' },
    });
    const describe = handlers.get(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
    if (!describe) throw new Error('Missing daemon projection handler');
    const { projection: rawProjection } = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(
        await describe({ machineId: 'voice-settings-machine' }),
    );
    const providerId = `${packed.pluginId}/conversation-mediated`;
    const { projection: settingsProjection } = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(
        await describe({ machineId: 'voice-settings-machine', selection: 'settings' }),
    );
    expect(Object.keys(settingsProjection.familiesById.voiceProviders?.entriesById ?? {})).toContain(providerId);
    const projection = normalizePluginUiProjection(rawProjection);
    expect(projection.voiceProvidersById[providerId]?.definition.settings?.fields.map(({ id }) => id))
        .toEqual(['profile', 'enableProvisioning', 'address', 'input.level']);
    await reconcileAppShellProjectedClientExecutables({
        projection: null, voice: null, voiceProviderProjection: projection, platform: 'web', executableHost,
    });

    const registry = createDefaultVoiceProviderRegistry();
    for (const id of ['speech-stt', 'speech-tts']) {
        const speechId = `${packed.pluginId}/${id}`;
        expect(registry.get(speechId)?.providerSettings?.fields.length).toBeGreaterThan(0);
        expect(Object.keys(settingsProjection.familiesById.voiceProviders?.entriesById ?? {})).toContain(speechId);
    }

    let stored: Record<string, unknown> = {};
    let selected: ((id: string) => void) | undefined;
    let recovery: ReturnType<typeof resolveVoiceSettingsRecoveryTarget> = null;
    function Screen() {
        const [voice, update] = React.useState(() => settingsParse(stored).voice);
        const setVoice = (next: VoiceSettings) => {
            const { delta, removedPersistedKeys } = projectVoiceSettingsServerDelta(
                normalizeVoiceSettingsLocalDelta({ voice: next }, settingsParse(stored)), stored,
            );
            stored = { ...stored, ...delta };
            for (const key of removedPersistedKeys) delete stored[key];
            update(next);
        };
        const props = { voice, setVoice, happierVoiceSupported: true, platformOs: 'web' };
        selected = useVoiceConversationsReadinessModel(props).selectService;
        return <>
            <VoiceProviderSection {...props} onRecoveryAction={(action, role) => {
                recovery = resolveVoiceSettingsRecoveryTarget(action, voice.providerId, role, voice);
            }} />
            <VoiceProviderProcessingDisclosureSection voice={voice} />
        </>;
    }
    const screen = await renderScreen(<Screen />);
    await act(async () => selected?.(providerId));
    const settingsGroup = (key: string) => screen.findAllByType(PluginSettingTextField)
        .find(node => node.props.field.key === key);
    expect(settingsGroup('address')?.props.value).toBe('');
    expect(settingsGroup('input.level')?.props.value).toBe('1');
    expect(screen.findByType(PluginSettingSwitchField).props.value).toBe(true);
    expect(screen.findByType(PluginSettingSelectField).props.value).toBe('balanced');

    const currentAddressAnchor = `voiceConversations.provider.${providerId}.address`;
    const recover = screen.findAll(node => typeof node.props.testID === 'string'
        && node.props.testID.startsWith('settings.voice.conversations.pipeline')
        && node.props.testID.endsWith('.recover'))[0]?.props.testID;
    expect(recover).toBeDefined();
    await screen.pressByTestIdAsync(recover);
    expect(recovery).toMatchObject({ params: { setting: currentAddressAnchor } });
    expect(screen.findAllByProps({ nativeID: `setting-${currentAddressAnchor}` }).length).toBeGreaterThan(0);
    expect(screen.getTextContent()).toContain('The WebSocket address you set');
    expect(screen.getTextContent()).toContain('No recordings are kept');
    await screen.pressByTestIdAsync('settings.voice.privacy.path.details');
    expect(screen.getTextContent()).toContain('Microphone audio goes to the configured endpoint.');

    const admitStart = () => resolveVoiceStartAdmission({
        bindingScope: 'global', daemonLocalVoiceUnavailable: false, globalStartAuthorized: true,
        providerId, platform: 'web', providerSettings: registry.get(providerId)?.providerSettings ?? null, registry,
        startSessionId: null, voiceSettings: settingsParse(stored).voice,
    });
    expect(admitStart().canStart).toBe(false);
    const address = 'wss://voice.example.test';
    for (const [fieldId, draft] of [['address', address], ['input.level', '2.5']]) {
        await act(async () => settingsGroup(fieldId)?.props.onChangeText(draft));
        await act(async () => settingsGroup(fieldId)?.props.onCommit());
    }
    const select = screen.findByType(PluginSettingSelectField);
    const toggle = screen.findByType(PluginSettingSwitchField);
    await act(async () => select.props.onChangeValue('expressive'));
    await act(async () => toggle.props.onChangeValue('enableProvisioning', false));

    stored = JSON.parse(JSON.stringify(stored));
    expect(settingsParse(stored).voice.providers[providerId]?.config).toEqual({
        address, 'input.level': 2.5, profile: 'expressive', enableProvisioning: false,
    });
    const reloaded = await renderScreen(<Screen />);
    expect(reloaded.findAllByType(PluginSettingTextField).find(node => node.props.field.key === 'address')?.props.value).toBe(address);
    expect(admitStart().canStart).toBe(true);

    const accountId = 'voice-settings-account';
    const serverId = 'voice-settings-home';
    const machineId = 'voice-settings-machine';
    for (const [key, path] of Object.entries({
        serversDir: join(temporaryRoot, 'servers'), settingsFile: join(temporaryRoot, 'settings.json'),
    })) {
        const original = Object.getOwnPropertyDescriptor(configuration, key);
        if (!original) throw new Error(`Missing host configuration property ${key}`);
        Object.defineProperty(configuration, key, { value: path });
        onTestFinished(() => { Object.defineProperty(configuration, key, original); });
    }
    await updateMachineRegistration(() => ({ machineId, accountId, confirmedByServer: true }), serverId);

    let version = 1;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (url.endsWith('/v1/account/encryption/currentness')) {
            return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        }
        if (url.endsWith('/v2/account/settings')) {
            return { status: 200, data: { content: { t: 'plain', v: stored }, version } };
        }
        throw new Error(`Unexpected HTTP read: ${url}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
        if (!url.endsWith('/v2/account/settings')) throw new Error(`Unexpected HTTP write: ${url}`);
        const request = AccountSettingsV2UpdateRequestSchema.parse(raw);
        expect(request.expectedVersion).toBe(version);
        if (request.content?.t !== 'plain') throw new Error('Expected plain Account settings');
        stored = request.content.v;
        return { status: 200, data: { success: true, version: ++version } };
    });
    const callMachineAction = vi.fn(async ({ request }: { request: unknown }) => await describe(request));
    const createExecutor = (owner: string) => {
        const token = `test.${Buffer.from(JSON.stringify({ sub: owner })).toString('base64url')}.test`;
        return createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            clientActionExecute: createCliTerminalClientActionExecutor(),
            ...createCliSettingsActionDeps({
                credentials: { token, encryption: null },
                serverId, serverHttpBaseUrl: 'https://voice-settings.example.test',
                isCredentialCurrent: undefined, savedSecretOperationContext: undefined,
            }, { callMachineAction }),
        });
    };
    const executor = createExecutor(accountId);
    const context = { surface: 'cli', authority: 'present_user', bypassApprovals: true } as const;
    const discovery = await executor.execute('settings.list', { query: 'WebSocket address' }, context);
    if (!discovery.ok) throw new Error(JSON.stringify(discovery));
    const listed = SettingsDeclarationActionOutputSchemasV1['settings.list'].parse(discovery.result);
    const setting = listed.items.find(({ anchor }) => anchor === currentAddressAnchor);
    if (!setting) throw new Error(JSON.stringify(listed));
    const { anchor } = setting;
    expect(setting).toMatchObject({ readable: true, writable: true });
    expect(callMachineAction).toHaveBeenCalledWith(expect.objectContaining({
        exactMachine: true, machineId, serverId, request: { machineId, selection: 'settings' },
    }));
    expect(await executor.execute('settings.get', { anchor }, context))
        .toMatchObject({ ok: true, result: { anchor, value: address } });
    const newAddress = 'wss://another-voice.example.test';
    const saved = await executor.execute('settings.set', { anchor, value: newAddress }, context);
    if (!saved.ok) throw new Error(JSON.stringify(saved));
    expect(saved.result).toMatchObject({ anchor, value: newAddress });
    expect(settingsParse(stored).voice.providers[providerId]?.config).toMatchObject({ address: newAddress });

    for (const [provider, pageId, fieldId, value] of [
        ['speech-stt', 'voiceDictation', 'model', 'alternate-stt'],
        ['speech-tts', 'voiceConversations', 'voice', 'alternate-voice'],
    ]) {
        const speechId = `${packed.pluginId}/${provider}`;
        const anchor = `${pageId}.provider.${speechId}.${fieldId}`;
        expect(await executor.execute('settings.set', { anchor, value }, context))
            .toMatchObject({ ok: true, result: { anchor, value } });
        expect(settingsParse(stored).voice.providers[speechId]?.config).toMatchObject({ [fieldId]: value });
    }

    callMachineAction.mockClear();
    const wrongAccount = await createExecutor('another-account').execute('settings.get', { anchor }, context);
    expect(callMachineAction).not.toHaveBeenCalled();
    expect(wrongAccount).toMatchObject({ ok: false, errorCode: 'setting_not_found' });
});
