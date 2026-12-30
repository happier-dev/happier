import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { createHash } from 'node:crypto';
import { createMemFs, createMemNativeDownload } from '@/dev/testkit/mocks/modelPackFileSystem';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Platform } from 'react-native';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { createDeferred, createMachineFixture, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createPlainMachineReadHttpResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import {
    DaemonVoiceInferenceModelStatusSchema,
    DaemonVoiceInferenceSttStreamStartResponseSchema,
    DaemonVoiceInferenceSttStreamStartRequestSchema,
} from '@happier-dev/protocol/daemon/voiceInference';
import { getDefaultModelPackId } from '@happier-dev/protocol/modelPacks/catalog';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { resolveSttPackId } from '../../../../cli/src/daemon/voiceInference/resolveSttPackId';
import { toVoiceInferenceError } from '../../../../cli/src/api/machine/voiceInferenceRpcResponses';
import type { SettingOperationContext } from '@/components/settings/catalog/settingDeclarations';

vi.mock('socket.io-client', async importOriginal => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
const deviceFs = createMemFs();
vi.mock('expo-file-system', () => ({ ...deviceFs.fs, Paths: { document: 'file:///docs/' } }));
// Exercise the web platform entry points with the browser's real capture owner under a media API fixture.
vi.mock('@/voice/runtime/mic/createLiveMicSession', () => vi.importActual('@/voice/runtime/mic/createLiveMicSession.web'));
vi.mock('@/voice/runtime/daemonInference/DaemonSpeechPcmCapture', () => vi.importActual('@/voice/runtime/daemonInference/DaemonSpeechPcmCapture.web'));
let respond: Parameters<typeof installSessionActionRpcBoundary>[0];
const rpc = installSessionActionRpcBoundary((request, context) => respond(request, context));
const { createVoiceSettingsAccountTestHarness, withVoiceSettingsCredentialResource } = await import('./panels/voiceSettingsAccountTestHarness');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { inspectVoiceSettingsSemanticReadiness } = await import('./voiceProviderReadinessInspection');
const { buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeResponseSchema }
    = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');

afterEach(() => standardCleanup());

describe('Voice semantic readiness independent reads', () => {
    it('reports the selected on-device Kokoro pack before and after removal', async () => {
        const platformDescriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { ...platformDescriptor, value: 'ios' });
        onTestFinished(() => { Object.defineProperty(Platform, 'OS', platformDescriptor); });
        const available = vi.spyOn(ExpoSpeechRecognitionModule, 'isRecognitionAvailable').mockReturnValue(true);
        onTestFinished(() => { available.mockRestore(); });
        const packId = getDefaultModelPackId('tts_sherpa')!;
        const { ensureModelPackInstalled, removeModelPack } = await import('@/voice/modelPacks/installer.native');
        const bytes = new Uint8Array([1]);
        const manifest = { packId, kind: 'tts_sherpa', model: 'kokoro', version: 'v1',
            files: [{ path: 'model.onnx', url: 'https://example.com/model.onnx', sizeBytes: 1,
                sha256: createHash('sha256').update(bytes).digest('hex') }] };
        const fetchImpl: typeof fetch = async input => new URL(String(input)).pathname.endsWith('manifest.json')
            ? Response.json(manifest) : new Response(bytes);
        await ensureModelPackInstalled({ packId, manifestUrl: 'https://example.com/manifest.json',
            mode: 'download_if_missing', signal: new AbortController().signal, timeoutMs: null },
            { fs: deviceFs.fs, fetch: fetchImpl, download: createMemNativeDownload(deviceFs.fs, fetchImpl) });
        const machineId = 'voice-setup-machine';
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({
            featureToggles: { voice: true },
            voice: { providerId: 'local_conversation', executionMachine: { mode: 'fixed', machineId },
                providers: { local_conversation: { schemaVersion: 1, config: {
                conversationMode: 'direct_session', stt: { provider: 'device' },
                tts: { provider: 'local_neural', localNeural: { execution: 'device', assetId: packId } },
            } } } },
        }));
        onTestFinished(account.dispose);
        const request = account.request.getMockImplementation()!;
        account.request.mockImplementation(async (input, init) => createPlainMachineReadHttpResponseFixture(
            new URL(String(input)).pathname, init, account.scope.accountId) ?? request(input, init));
        await publishMachineInventoryForTest(account.scope, [createMachineFixture({ id: machineId,
            activeAt: Date.now(), storageMode: 'plain',
            access: createPlainMachineRowFixture({ id: machineId, accountId: account.scope.accountId }).access })]);
        const context: SettingOperationContext = { isCurrent: () => true,
            isFeatureEnabled: async () => false, readSettings: async () => account.settings,
            mutateSettings: async () => { throw new Error('Unexpected Settings write'); },
            services: { readConnectedAccountPurposes: async () => account.purposes.value } };
        const input = { settings: account.settings, purpose: 'conversation' as const, context,
            machine: { selectedMachineId: null, machineId: null, machineLabel: null, selectionKind: 'none' as const },
            isCurrent: () => true };
        const installed = await inspectVoiceSettingsSemanticReadiness(input);
        expect(installed.roles.hear?.status).toBe('ready');
        expect.soft(installed.roles.speak?.status).toBe('ready');
        const [
            { InjectedAuthProvider }, { VoiceConversationsSettingsScreen }, { VoiceSetupBlockProjection },
            { VoicePipelineView }, { VoiceSetupPanel },
        ] = await Promise.all([
            import('@/auth/context/AuthContext'),
            import('./screens/VoiceConversationsSettingsScreen'),
            import('./setup/VoiceSetupItem'),
            import('./pipeline/VoicePipelineView'),
            import('./setup/VoiceSetupPanel'),
        ]);
        type SetupItem = Parameters<React.ComponentProps<typeof VoiceSetupBlockProjection>['publish']>[0];
        const setupPresentation = { panelOpen: true, setPanelOpen: () => {} };
        function OpenVoiceSurfaces() {
            const [item, publish] = React.useState<SetupItem>(null);
            return React.createElement(React.Fragment, null,
                React.createElement(VoiceConversationsSettingsScreen),
                React.createElement(VoiceSetupBlockProjection, { layout: 'wide', presentation: setupPresentation, publish }),
                item?.renderPanel?.({ close: () => {} }));
        }
        const screen = await renderScreen(React.createElement(InjectedAuthProvider, {
            credentials: account.credentials, children: React.createElement(OpenVoiceSurfaces),
        }));
        onTestFinished(screen.unmount);
        const pipelineRole = (role: 'hear' | 'speak') =>
            (screen.findByType(VoicePipelineView).props as React.ComponentProps<typeof VoicePipelineView>)
                .pipeline.steps.find(step => step.roles.includes(role))?.readiness;
        const setupFacts = () =>
            (screen.findByType(VoiceSetupPanel).props as React.ComponentProps<typeof VoiceSetupPanel>).model.facts;
        await vi.waitFor(() => {
            expect(pipelineRole('hear')?.status).toBe('ready');
            expect(pipelineRole('speak')?.status).toBe('ready');
            expect(setupFacts().readiness?.code).toBe('ready');
            expect(setupFacts().steps.find(step => step.id === 'readiness')?.state).toBe('done');
        });

        await act(() => removeModelPack({ packId }, { fs: deviceFs.fs }));
        await vi.waitFor(() => {
            expect(pipelineRole('hear')?.status).toBe('ready');
            expect(pipelineRole('speak')).toMatchObject({ code: 'model_missing', recoveryAction: 'install_model' });
            expect(setupFacts().readiness).toMatchObject({ code: 'model_missing', recoveryAction: 'install_model' });
            expect(screen.findByTestId('voice-setup.step.readiness.recover')).not.toBeNull();
        });
        const removed = await inspectVoiceSettingsSemanticReadiness(input);
        expect(removed.roles.speak).toMatchObject({ code: 'model_missing', recoveryAction: 'install_model' });
    });

    it.each(['agent', 'provider'] as const)('reads independent facts while the %s probe is still pending', async blockedProbe => {
        const machineId = `readiness-${blockedProbe}-model-overlap`;
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ experiments: true,
            featureToggles: { voice: true, 'voice.agent': true },
            voice: { providerId: 'local_conversation', executionMachine: { mode: 'fixed', machineId },
                providers: { local_conversation: { schemaVersion: 1, config: {
                    conversationMode: 'agent', agent: { agentSource: 'agent', agentId: 'claude',
                        chatModelSource: 'custom', chatModelSelection: {
                            agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: 'unconfigured-provider', modelId: 'test-model',
                        } }, stt: { provider: blockedProbe === 'provider' ? 'happier.voice.google/gemini-stt' : 'device' }, tts: { provider: 'device' },
                } } } } }));
        onTestFinished(account.dispose);
        if (blockedProbe === 'provider') {
            const { createDefaultVoiceProviderRegistry } = await import('@/voice/registry/defaultRegistry');
            const entry = createDefaultVoiceProviderRegistry().get('happier.voice.google/gemini-stt');
            if (entry?.kind !== 'voice.speech-engine.v1' || !entry.declaration?.credentials) throw new Error('Expected bundled speech credential declaration');
            account.replaceSettings(await withVoiceSettingsCredentialResource(account, { settings: account.settings,
                declaration: entry.declaration, pluginId: entry.pluginId, resourceId: 'readiness-speech-key', machineId }));
        }
        const request = account.request.getMockImplementation()!;
        account.request.mockImplementation(async (input, init) => createPlainMachineReadHttpResponseFixture(
            new URL(String(input)).pathname, init, account.scope.accountId) ?? request(input, init));
        await publishMachineInventoryForTest(account.scope, [createMachineFixture({ id: machineId,
            activeAt: Date.now(), storageMode: 'plain',
            access: createPlainMachineRowFixture({ id: machineId, accountId: account.scope.accountId }).access })]);
        const deferred = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1, projectionDigest: 'a'.repeat(64), projection: { v: 2, generation: 1,
                installedPackagesById: {}, agentsById: { claude: { id: 'claude', title: 'Claude',
                    identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
                    capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } },
                actionsById: {}, familiesById: { providers: { family: 'providers', entriesById: {} } },
                resourcesById: {}, settingsById: {}, diagnostics: [],
            },
        }));
        const capabilitiesRelease = createDeferred<void>();
        let credentialInspections = 0;
        let capabilities = 0;
        let providerSections = 0;
        let blockCapabilities = true;
        const capabilityRequests: unknown[] = [];
        respond = async ({ method, params }) => {
            if (method.includes('contributionRegistryProjection.describe')) {
                const read = params && typeof params === 'object' && 'sectionRead' in params
                    ? params.sectionRead as { digest: string; offset: number; includeDigests?: readonly string[] } : null;
                if (!read) return deferred.manifest;
                const providerDigest = deferred.manifest.sections['familiesById.providers'];
                if (read.digest === providerDigest || read.includeDigests?.includes(providerDigest)) providerSections++;
                return deferred.read(read.digest, read.offset, read.includeDigests);
            }
            if (method.endsWith(RPC_METHODS.DAEMON_VOICE_CLIENT_RAW_CREDENTIAL_AUTHORIZATION_INSPECT)) {
                credentialInspections++;
                if (blockCapabilities && blockedProbe === 'provider') await capabilitiesRelease.promise;
                return { ok: false, errorCode: 'unavailable' };
            }
            if (method.endsWith('capabilities.detect')) {
                const requests = params && typeof params === 'object' && 'requests' in params && Array.isArray(params.requests)
                    ? params.requests : [];
                capabilityRequests.push(requests);
                if (requests.some(request => request && typeof request === 'object' && 'id' in request
                    && typeof request.id === 'string' && request.id.startsWith('cli.'))) {
                    capabilities++;
                    if (blockCapabilities && blockedProbe === 'agent') await capabilitiesRelease.promise;
                }
                return { protocolVersion: 1, results: {} };
            }
            return { jobs: [] };
        };
        const context: SettingOperationContext = { isCurrent: () => true,
            isFeatureEnabled: async featureId => featureId === 'voice.agent',
            readSettings: async () => account.settings, mutateSettings: async () => { throw new Error('Unexpected Settings write'); },
            services: { readConnectedAccountPurposes: async () => account.purposes.value } };
        const input = { settings: account.settings, purpose: 'conversation' as const, context,
            machine: { selectedMachineId: machineId, machineId, machineLabel: machineId, selectionKind: 'resolved' as const },
            isCurrent: () => true };
        const pending = inspectVoiceSettingsSemanticReadiness(input);
        let result: Awaited<typeof pending> | undefined;
        try {
            await vi.waitFor(() => {
                if (blockedProbe === 'provider') expect(credentialInspections).toBeGreaterThan(0);
                expect(capabilities, JSON.stringify(capabilityRequests)).toBeGreaterThan(0);
                expect(providerSections).toBeGreaterThan(0);
            });
        } finally {
            capabilitiesRelease.resolve();
            result = await pending;
        }
        blockCapabilities = false;
        expect(result).toEqual(await inspectVoiceSettingsSemanticReadiness(input));
        expect(account.writes).toHaveLength(0);
    });
    it.each([
        { packId: 'example.speech/recognizer', plugin: true, expected: 'ready' },
        { packId: getDefaultModelPackId('stt_sherpa')!, plugin: false, expected: 'incompatible' },
    ] as const)('reports an installed recognizer as $expected with Voice language Arabic and App locale English', async ({
        packId, plugin, expected,
    }) => {
        const platformDescriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { ...platformDescriptor, value: 'web' });
        onTestFinished(() => { Object.defineProperty(Platform, 'OS', platformDescriptor); });
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { VoiceConversationsSettingsScreen } = await import('./screens/VoiceConversationsSettingsScreen');
        const { VoicePipelineView } = await import('./pipeline/VoicePipelineView');
        const { useVoiceAttemptControl } = await import('@/components/voice/attempt/useVoiceAttemptControl');
        const { VoiceTopBarPresence } = await import('@/components/voice/presence/VoiceTopBarPresence');
        const { VoiceHoldButton } = await import('@/components/voice/attempt/VoiceHoldButton');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const { VoiceSessionRuntime } = await import('@/voice/session/VoiceSessionRuntime');
        const { getVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        const { installVoiceWebRtcBrowserBoundary, TestVoiceAudioContext } = await import('@/dev/testkit/harness/voiceWebRtcHarness');
        const audio = new TestVoiceAudioContext();
        const browser = installVoiceWebRtcBrowserBoundary({ createAudioContext: () => audio as unknown as AudioContext });
        onTestFinished(browser.restore);
        vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
        const { storage } = await import('@/sync/domains/state/storage');
        const { t } = await import('@/text');
        const machineId = 'machine-1';
        const caseId = plugin ? 'plugin-language' : 'arabic-language';
        const model = DaemonVoiceInferenceModelStatusSchema.parse({
            packId, kind: 'stt_sherpa', model: 'Plugin Recognizer',
            ...(plugin ? { pluginIdentity: { pluginId: 'example.speech', packId: 'recognizer' } } : {}),
            runtimeFamily: 'sherpa_zipformer_streaming', runtimeSupported: true,
            executionSupport: ['daemon'], installState: 'installed', updatedAtMs: 1,
        });
        const base = createRootLayoutFeaturesResponse();
        const features = createRootLayoutFeaturesResponse({
            features: {
                voice: { enabled: true },
                machines: { enabled: true, liveStream: {
                    ...base.features.machines.liveStream, enabled: true, serverRouted: { enabled: true },
                } },
            },
            capabilities: { machines: { ...base.capabilities.machines, liveStream: { serverRouted: {
                disabledReason: null, caps: {
                    maxBitrateBps: 96_000, maxFramesPerSecond: 50, maxFrameBytes: 16_384, maxDurationMs: 60_000,
                    maxTotalBytes: 4_000_000, maxConcurrentStreamsPerAccount: 2,
                    maxConcurrentStreamsPerSocket: 1, maxConcurrentStreamsPerMachine: 1,
                },
            } } } },
        });
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({
            experiments: true, preferredLanguage: 'en', featureToggles: { voice: true, 'voice.daemonInference': true },
            voice: { providerId: 'local_conversation', executionMachine: { mode: 'fixed', machineId },
                providers: { local_conversation: { schemaVersion: 1, config: {
                    conversationMode: 'direct_session', tts: { provider: 'device' },
                    stt: { provider: 'local_neural', localNeural: { execution: 'daemon', assetId: packId, language: 'ar' } },
                } } } },
        }), { features, serverUrl: `https://${caseId}.test`, accountId: caseId });
        onTestFinished(account.dispose);
        const request = account.request.getMockImplementation()!;
        account.request.mockImplementation(async (input, init) => createPlainMachineReadHttpResponseFixture(
            new URL(String(input)).pathname, init, account.scope.accountId) ?? request(input, init));
        await publishMachineInventoryForTest(account.scope, [createMachineFixture({ id: machineId,
            activeAt: Date.now(), storageMode: 'plain',
            access: createPlainMachineRowFixture({ id: machineId, accountId: account.scope.accountId }).access })]);
        const observedRequests = rpc.length;
        const machineRequests = (method: string) => rpc.slice(observedRequests).filter(request => request.method.endsWith(`:${method}`));
        respond = async request => {
            if (request.method.endsWith(':' + RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_START)) {
                const { packId, language } = DaemonVoiceInferenceSttStreamStartRequestSchema.parse(request.params);
                try {
                    resolveSttPackId(packId, language, true);
                } catch (error) {
                    return DaemonVoiceInferenceSttStreamStartResponseSchema.parse(toVoiceInferenceError(error));
                }
                throw new Error('Expected the daemon to refuse Arabic before opening a stream');
            }
            return { ok: true, models: [model] };
        };

        const sessionAddress = { serverId: account.scope.serverId, sessionId: `voice-recognition-${caseId}` };
        storage.setState(state => ({
            sessions: { ...state.sessions, [sessionAddress.sessionId]: createSessionFixture({ id: sessionAddress.sessionId, serverId: sessionAddress.serverId }) },
        }));
        function Surfaces() {
            const voice = useVoiceAttemptControl({ kind: 'session', sessionAddress });
            return React.createElement(React.Fragment, null,
                React.createElement(VoiceSessionRuntime),
                React.createElement(VoiceTopBarPresence, { voice }),
                React.createElement(VoiceConversationsSettingsScreen));
        }
        const screen = await renderScreen(React.createElement(InjectedAuthProvider, {
            credentials: account.credentials, children: React.createElement(Surfaces),
        }));
        onTestFinished(screen.unmount);
        await vi.waitFor(() => {
            const { pipeline } = screen.findByType(VoicePipelineView).props as React.ComponentProps<typeof VoicePipelineView>;
            expect(pipeline.steps.find(step => step.roles.includes('hear'))?.readiness).toMatchObject({ status: expected });
        });
        await vi.waitFor(() => {
            const voice = screen.findByType(VoiceTopBarPresence).props.voice;
            expect(screen.findHostByTestId('voice-top-bar-rest')?.props.accessibilityLabel,
                JSON.stringify({ snapshot: getVoiceSessionSnapshot(), refusal: voice.startRefusal })).toBe(t('voiceAssistant.startVoice'));
        });
        const appVoiceButton = screen.findHostByTestId('voice-top-bar-rest');
        expect(appVoiceButton?.props.accessibilityLabel).toBe(t('voiceAssistant.startVoice'));
        expect(appVoiceButton?.props.accessibilityHint).toBe(t('voiceSurface.orbStartHint'));
        expect(screen.findByType(VoiceHoldButton).props.tooltip).toContain(t('voicePresence.talkWithVoice'));
        function renderedText(value: string) {
            return screen.findAll(node => typeof node.type === 'string' && node.children.includes(value));
        }
        if (expected === 'incompatible') {
            await act(async () => appVoiceButton?.props.onPress());
            await vi.waitFor(() => {
                const start = machineRequests(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_START);
                expect(start, JSON.stringify(getVoiceSessionSnapshot())).toHaveLength(1);
                expect(DaemonVoiceInferenceSttStreamStartRequestSchema.parse(start[0]?.params)).toMatchObject({
                    packId, language: 'ar',
                });
            });
            await vi.waitFor(() => {
                const pillText = screen.findByTestId('voice-status-line')?.findAll(node => typeof node.props.children === 'string')
                    .map(node => node.props.children);
                expect(pillText, JSON.stringify(getVoiceSessionSnapshot())).toContain(
                    'No speech model understands this language yet. Choose another language or another service.');
                const recovery = screen.findAllByType(RoundButton)
                    .find(button => button.props.testID === 'voice-top-bar-transport-recover');
                expect(recovery?.props).toMatchObject({ title: 'Set up' });
            });
            const languageRow = screen.findAll(node => typeof node.type === 'string'
                && typeof node.props.onPress === 'function'
                && node.props.accessibilityLabel?.includes('Arabic'))[0]!;
            expect(languageRow).toBeTruthy();
            act(() => languageRow.props.onPress());
            await vi.waitFor(() => expect(renderedText(t('settingsVoice.language.autoDetect'))).not.toHaveLength(0));
            expect(renderedText(t('settingsVoice.language.options.english'))).not.toHaveLength(0);
        }
        const hear = expected === 'incompatible'
            ? { status: expected, code: 'language_unavailable', reasonKey: 'voice.readiness.language_unavailable', recoveryAction: 'switch_provider' }
            : { status: expected };
        const { pipeline } = screen.findByType(VoicePipelineView).props as React.ComponentProps<typeof VoicePipelineView>;
        expect(pipeline.steps.find(step => step.roles.includes('hear'))?.readiness).toMatchObject(hear);
        const context: SettingOperationContext = { isCurrent: () => true,
            isFeatureEnabled: async featureId => featureId === 'voice.daemonInference',
            readSettings: async () => account.settings,
            mutateSettings: async () => { throw new Error('Unexpected Settings write'); },
            services: { readConnectedAccountPurposes: async () => account.purposes.value } };
        await expect(inspectVoiceSettingsSemanticReadiness({
            settings: account.settings, purpose: 'conversation', context, isCurrent: () => true,
            machine: { selectedMachineId: machineId, machineId, machineLabel: machineId, selectionKind: 'resolved' },
        })).resolves.toMatchObject({ models: expected === 'ready' ? [model] : [], roles: { hear } });
    });

    it.each(['web', 'ios'] as const)('starts applicable reads together and preserves the complete %s result', async platform => {
        const platformDescriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { ...platformDescriptor, value: platform });
        onTestFinished(() => { Object.defineProperty(Platform, 'OS', platformDescriptor); });
        const machineId = `readiness-parallel-${platform}`;
        const packId = getDefaultModelPackId('tts_sherpa');
        const account = await createVoiceSettingsAccountTestHarness(settingsParse({ experiments: true,
            featureToggles: { voice: true, 'voice.daemonInference': true },
            voice: { providerId: 'local_conversation', executionMachine: { mode: 'fixed', machineId },
                providers: { local_conversation: { schemaVersion: 1, config: {
                    conversationMode: 'direct_session', stt: { provider: 'device' },
                    tts: { provider: 'local_neural', localNeural: { execution: 'daemon', assetId: packId } },
                } } } } }));
        onTestFinished(account.dispose);
        const request = account.request.getMockImplementation()!;
        account.request.mockImplementation(async (input, init) => createPlainMachineReadHttpResponseFixture(
            new URL(String(input)).pathname, init, account.scope.accountId) ?? request(input, init));
        await publishMachineInventoryForTest(account.scope, [createMachineFixture({ id: machineId,
            activeAt: Date.now(), storageMode: 'plain',
            access: createPlainMachineRowFixture({ id: machineId, accountId: account.scope.accountId }).access })]);
        const model = DaemonVoiceInferenceModelStatusSchema.parse({ packId, kind: 'tts_sherpa',
            model: 'kokoro', executionSupport: ['daemon'], installState: 'installed', updatedAtMs: 1 });
        respond = async () => ({ ok: true, models: [model] });
        const context: SettingOperationContext = { isCurrent: () => true,
            isFeatureEnabled: async featureId => featureId === 'voice.daemonInference',
            readSettings: async () => account.settings, mutateSettings: async () => { throw new Error('Readiness must not mutate Settings'); },
            services: { readConnectedAccountPurposes: async () => {
                await account.purposes.hydrate(account.scope);
                return account.purposes.value;
            } } };
        const input = { settings: account.settings, purpose: 'conversation' as const, context,
            machine: { selectedMachineId: machineId, machineId, machineLabel: machineId, selectionKind: 'resolved' as const },
            isCurrent: () => true };
        const baseline = await inspectVoiceSettingsSemanticReadiness(input);
        expect(baseline.models).toEqual([model]);
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        const releaseCredentials = createDeferred<void>();
        respond = async () => { entered.resolve(); await release.promise; return { ok: true, models: [model] }; };
        let credentialsStarted = 0;
        const readCredentials = TokenStorage.getCredentialsForServerUrl.bind(TokenStorage);
        // Observe the device-storage boundary and retain its real credential lookup.
        const credentialsRead = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async (...args) => {
            credentialsStarted++;
            await releaseCredentials.promise;
            return readCredentials(...args);
        });
        let purposesStarted = 0;
        const readPurposes = context.services!.readConnectedAccountPurposes!;
        const nativeProbe = vi.spyOn(ExpoSpeechRecognitionModule, 'isRecognitionAvailable');
        // Left in place, the next case would wrap this credential reader and call itself for ever.
        onTestFinished(() => { credentialsRead.mockRestore(); nativeProbe.mockRestore(); });
        const pending = inspectVoiceSettingsSemanticReadiness({ ...input, context: { ...context,
            services: { readConnectedAccountPurposes: async signal => {
                purposesStarted++;
                await release.promise;
                return readPurposes(signal);
            } } } });
        try {
            await vi.waitFor(() => {
                expect(purposesStarted).toBe(1);
                expect(credentialsStarted).toBeGreaterThan(0);
                expect(nativeProbe).toHaveBeenCalledTimes(platform === 'ios' ? 1 : 0);
            });
            releaseCredentials.resolve();
            await entered.promise;
            release.resolve();
            expect(await pending).toEqual(baseline);
            respond = async () => ({ ok: false, errorCode: 'runtime_unavailable', error: 'Inference runtime unavailable' });
            await expect(inspectVoiceSettingsSemanticReadiness(input)).resolves.toMatchObject({ models: [] });
            const purposeFailure = Object.assign(new Error('Purpose catalog unavailable'), { code: 'catalog_unavailable' });
            await expect(inspectVoiceSettingsSemanticReadiness({ ...input, context: { ...context,
                services: { readConnectedAccountPurposes: async () => { throw purposeFailure; } } },
            })).rejects.toBe(purposeFailure);
            const { readLocalConversationVoiceSettings, writeLocalConversationVoiceSettings } = await import('@/sync/domains/settings/voiceSettings');
            const local = readLocalConversationVoiceSettings(account.settings.voice);
            const fallbackInput = { ...input, settings: { ...account.settings,
                voice: writeLocalConversationVoiceSettings(account.settings.voice, { ...local,
                    stt: { ...local.stt, provider: 'happier.voice.google/gemini-stt' } }) },
                context: { ...context, services: undefined } };
            respond = async () => ({ ok: true, models: [model] });
            await expect(inspectVoiceSettingsSemanticReadiness(fallbackInput)).resolves.toMatchObject({ models: [model] });
            const { beginConnectedAccountCatalogLoad } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
            beginConnectedAccountCatalogLoad(account.scope, 'purposes', true);
            const fallbackEntered = createDeferred<void>();
            const fallbackRelease = createDeferred<void>();
            respond = async () => { fallbackEntered.resolve(); await fallbackRelease.promise; return { ok: true, models: [model] }; };
            const fallbackPending = inspectVoiceSettingsSemanticReadiness(fallbackInput);
            try {
                await fallbackEntered.promise;
                await account.purposes.hydrate(account.scope);
                fallbackRelease.resolve();
                await expect(fallbackPending).resolves.toMatchObject({ models: [model] });
            } finally {
                fallbackRelease.resolve();
                await fallbackPending.catch(() => {});
            }
            expect(account.writes).toHaveLength(0);
        } finally {
            releaseCredentials.resolve();
            release.resolve();
            await pending;
        }
    });
});
