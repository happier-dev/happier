import * as React from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createVoiceSettingsAccountTestHarness, withVoiceSettingsCredentialResource } from '@/voice/settings/panels/voiceSettingsAccountTestHarness';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { refreshSavedSecretCatalog } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { DaemonVoiceClientRawCredentialAuthorizationInspectResponseV1Schema,
  DaemonVoiceClientRawCredentialAuthorizationRequestV1Schema } from '@happier-dev/protocol/daemon/voiceCredentials';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createHash } from 'node:crypto';
import { createDeferred, flushHookEffects, registerStandardCleanupTarget, renderScreen, waitForTestEvent } from '@/dev/testkit';
import { createMemFs, createMemNativeDownload } from '@/dev/testkit/mocks/modelPackFileSystem';
import { createNativeVoicePcmCaptureHarness } from '@/dev/testkit/harness/nativeVoicePcmCapture';
import type { VoicePcmCapture } from '@happier-dev/audio-stream-native';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';

import { VoiceProviderContributionSchema } from '@happier-dev/protocol/plugins/contributions/voice';

import { installVoiceSettingsPanelCommonModuleMocks } from '@/voice/settings/panels/voiceSettingsPanelTestHelpers';
import {
  commitExternalVoiceProviderRegistration,
  removeExternalVoiceProviderRegistration,
} from '@/voice/registry/externalVoiceProviderRegistrations';
import { createVoiceProviderRegistry } from '@/voice/registry/providerRegistry';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const storageBoundary = vi.hoisted(() => ({
  platformOs: 'ios',
  capture: null as VoicePcmCapture | null,
  createStreamingRecognizer: vi.fn(async () => {}),
}));
let dictationFs = createMemFs();
vi.mock('expo-file-system', () => ({
  get Directory() { return dictationFs.fs.Directory; },
  get File() { return dictationFs.fs.File; },
  Paths: { document: 'file:///docs/' },
}));
vi.mock('@/voice/settings/voiceDeviceModelPackOperation', () => import('@/voice/settings/voiceDeviceModelPackOperation.native'));
vi.mock('expo-file-system/legacy', () => ({
  FileSystemSessionType: { FOREGROUND: 'foreground' },
  createDownloadResumable: (_url: string, fileUri: string) => ({
    downloadAsync: async () => {
      dictationFs.files.set(fileUri, new Uint8Array([1]));
      return { status: 200, headers: {} };
    },
    cancelAsync: async () => {},
  }),
}));
const providerFocus = vi.hoisted(() => vi.fn());
const daemonResponse = vi.hoisted(() => vi.fn<(method: string, payload: unknown) => Promise<unknown>>());
vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installSessionActionRpcBoundary(request => daemonResponse(request.method.slice(request.method.indexOf(':') + 1), request.params));

installVoiceSettingsPanelCommonModuleMocks({
  reactNative: async () => {
    const {
      createFocusablePressableMock,
      createReactNativeWebMock,
    } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
      Platform: {
        get OS() {
          return storageBoundary.platformOs;
        },
        select: (values: any) => values[storageBoundary.platformOs] ?? values.default,
      },
      View: (props: any) => React.createElement('View', props, props.children),
      Pressable: createFocusablePressableMock(providerFocus),
      useWindowDimensions: () => ({ width: 1024, height: 768, scale: 1, fontScale: 1 }),
    });
  },
  icons: async () => ({
    Ionicons: (props: any) => React.createElement('Ionicons', props),
  }),
  storage: async () => await vi.importActual('@/sync/domains/state/storage'),
  text: async () => await vi.importActual('@/text'),
  // These cases select/edit inline fields and inspect passive readiness; none
  // invokes a dialog. Keep the real manager/provider graph without a fake host.
  modal: async () => await vi.importActual('@/modal'),
});

vi.mock('expo-clipboard', () => ({
  setStringAsync: vi.fn(),
}));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
  pathname: () => SETTINGS_ROUTES.voiceDictation,
}).module);
// Resolve the real platform entrypoints as the fixture moves from web to iOS.
vi.mock('@/voice/dictation/voiceDictationNativeModelReadiness', async () =>
  await vi.importActual('@/voice/dictation/voiceDictationNativeModelReadiness.native'));
vi.mock('@/voice/settings/panels/localStt/providers/localNeural/LocalNeuralSttSettings', async () => {
  const [native, web] = await Promise.all([
    vi.importActual<typeof import('@/voice/settings/panels/localStt/providers/localNeural/LocalNeuralSttSettings.native')>(
      '@/voice/settings/panels/localStt/providers/localNeural/LocalNeuralSttSettings.native'),
    vi.importActual<typeof import('@/voice/settings/panels/localStt/providers/localNeural/LocalNeuralSttSettings.web')>(
      '@/voice/settings/panels/localStt/providers/localNeural/LocalNeuralSttSettings.web'),
  ]);
  return {
    LocalNeuralSttSettings: (props: React.ComponentProps<typeof native.LocalNeuralSttSettings>) => {
      const Settings = storageBoundary.platformOs === 'web' ? web.LocalNeuralSttSettings : native.LocalNeuralSttSettings;
      return <Settings {...props} />;
    },
  };
});
vi.mock('@happier-dev/audio-stream-native', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/audio-stream-native')>(),
  getSharedVoicePcmCapture: () => storageBoundary.capture,
}));
vi.mock('@happier-dev/sherpa-native', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/sherpa-native')>(),
  getOptionalHappierSherpaNativeModule: () => storageBoundary.capture ? {
    createStreamingRecognizer: storageBoundary.createStreamingRecognizer,
    releaseAssetsDir: async () => {},
    cancel: async () => {},
  } : null,
}));

import {
  readLocalConversationVoiceSettings,
  readLocalDirectVoiceSettings,
  voiceSettingsDefaults,
  voiceSettingsParse,
  type VoiceSettings,
  writeLocalConversationVoiceSettings,
  writeLocalDirectVoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import type { VoiceProviderLocalAvailability } from '@/voice/settings/voiceProviderLocalAvailability';

const EXTERNAL_DICTATION_STT_PROVIDER_ID = 'acme.dictation/stt';

function registerExternalDictationSttProvider(): void {
  const declaration = VoiceProviderContributionSchema.parse({
    id: 'stt',
    title: 'Acme Dictation',
    kind: 'speech',
    roles: ['dictation_stt'],
    platforms: ['ios'],
    settings: {
      schemaVersion: 2,
      fields: [{
        id: 'model',
        title: 'Model',
        schema: { type: 'string', minLength: 1, maxLength: 128 },
        default: 'acme-default',
        presentation: { control: 'text' },
      }],
    },
  });
  if (declaration.kind !== 'speech') throw new Error('expected speech declaration');
  const descriptor = createVoiceProviderRegistry({
    bundledContributions: [{
      pluginId: 'acme.dictation',
      providerId: EXTERNAL_DICTATION_STT_PROVIDER_ID,
      declaration,
    }],
    bundledPresentations: [{
      providerId: EXTERNAL_DICTATION_STT_PROVIDER_ID,
      settingsSectionId: 'voice.acme.dictation',
      createSettingsSpec: () => ({
        titleKey: 'Acme Dictation',
        subtitleKey: 'Configurable external speech',
        detailKey: 'Configurable external speech',
        iconName: 'cloud',
        fields: [{
          fieldId: 'model',
          titleKey: 'Model',
          subtitleKey: 'Model',
        }],
        test: null,
      }),
    }],
  }).get(EXTERNAL_DICTATION_STT_PROVIDER_ID);
  if (!descriptor) throw new Error('expected external Voice descriptor');
  const token = {};
  commitExternalVoiceProviderRegistration({
    token,
    pluginId: 'acme.dictation',
    localId: 'stt',
    providerId: EXTERNAL_DICTATION_STT_PROVIDER_ID,
    descriptor,
    adapter: null,
  });
  onTestFinished(() => removeExternalVoiceProviderRegistration(token));
}

const localAvailability = {
  browserSpeech: {
    support: 'available',
    onDevice: 'available',
  },
  daemon: {
    featureEnabled: true,
    route: 'direct',
    modelState: 'ready',
    runtimeState: 'available',
  },
  nativeDevice: {
    requested: true,
    speechRecognition: 'available',
  },
} as const satisfies VoiceProviderLocalAvailability;

function findRenderedItem(tree: ReturnType<typeof create>, testID: string) {
  const item = tree.root
    .findAll((node) => node.props.testID === testID)
    .at(0);
  if (!item) throw new Error(`Missing rendered Item: ${testID}`);
  return item;
}

// Load the real owner graph during collection, not inside a renderer's act/test budget.
await import('./DictationSettingsSection');


/**
 * Dictation's readiness as the page reports it (lab v12): the chosen engine's row opens its readiness facts only while
 * the engine needs the person; a ready chosen engine says Ready at its row's end and its row stays collapsed.
 */
function dictationCardReadiness(tree: { root: { findAll: (predicate: (node: any) => boolean) => any[] } }) {
  const card = tree.root.findAll((node) => node.props?.testID === 'settings.voice.dictation.pipeline' && node.props?.pipeline)[0];
  if (card) return card.props.pipeline.readiness ?? null;
  const list = tree.root.findAll((node) => node.props?.accessibilityLabel === t('settingsVoice.pages.dictation.engineTitle')
    && Array.isArray(node.props?.options))[0];
  const chosen = list?.props.options.find((option: { id: string }) => option.id === list.props.value);
  return chosen?.trailing === t('settingsVoice.pages.pipeline.ready') ? { status: 'ready' as const } : null;
}

function dictationRecoverActions(tree: { root: { findAll: (predicate: (node: any) => boolean) => any[] } }) {
  return tree.root.findAll((node) => typeof node.props?.testID === 'string'
    && node.props.testID.startsWith('settings.voice.dictation.pipeline')
    && node.props.testID.endsWith('.recover')
    && typeof node.props.onPress === 'function');
}

describe('DictationSettingsSection', () => {
  it('updates readiness when the selected native pack is installed and removed in its row', async () => {
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const { Modal } = await import('@/modal');
    const { resolveModelPackManifestUrl } = await import('@/voice/modelPacks/manifests');
    const packId = 'sherpa-onnx-streaming-zipformer-en-2023-06-26';
    dictationFs = createMemFs();
    const account = await createVoiceSettingsAccountTestHarness(settingsParse({
      actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.invoke': ['ui'] } },
      voice: { dictation: { sttBinding: 'explicit', language: 'en', stt: {
        provider: 'local_neural', localNeural: { assetId: packId, execution: 'device' },
      } } },
    }));
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    onTestFinished(async () => { confirm.mockRestore(); vi.unstubAllGlobals(); await account.dispose(); });
    const manifestUrl = resolveModelPackManifestUrl({ packId });
    const manifest = { packId, kind: 'stt_sherpa', model: 'zipformer_transducer', version: 'v1',
      files: [{ path: 'model.onnx', url: 'https://example.com/model.onnx', sizeBytes: 1,
        sha256: createHash('sha256').update(new Uint8Array([1])).digest('hex') }] };
    const fetchForAccount = globalThis.fetch;
    if (!manifestUrl) throw new Error('Expected a published STT model pack');
    vi.stubGlobal('fetch', ((input, init) => new URL(String(input)).pathname === new URL(manifestUrl).pathname
      ? Promise.resolve(Response.json(manifest)) : fetchForAccount(input, init)) satisfies typeof fetch);
    const setVoice = vi.fn();
    const { tree } = await renderScreen(<DictationSettingsSection voice={account.settings.voice}
      setVoice={setVoice} executionMachineId={null} localAvailability={localAvailability} />);
    const row = (title: string) => tree.root.findAll(node => node.props.title === title)
      .find(node => typeof node.props.onPress === 'function');
    const removeRow = () => row(t('settingsVoice.local.localNeuralStt.removeModelFiles.title'));
    expect(dictationCardReadiness(tree)?.reasonKey).toBe('voice.readiness.model_missing');
    await act(async () => { row(t('settingsVoice.local.localNeuralStt.modelFiles.title'))!.props.onPress(); });
    await vi.waitFor(() => expect(removeRow()).toBeDefined());
    expect.soft(dictationCardReadiness(tree)?.status).toBe('ready');
    await act(async () => { removeRow()!.props.onPress(); });
    await vi.waitFor(() => expect(removeRow()).toBeUndefined());
    expect(dictationCardReadiness(tree)?.reasonKey).toBe('voice.readiness.model_missing');
    expect(setVoice).not.toHaveBeenCalled();
  });

  it('offers phone recovery for Auto Parakeet saved on web and starts the chosen native model', async () => {
    const parakeet = 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8';
    const phonePack = 'sherpa-onnx-streaming-zipformer-en-2023-06-26';
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    const { createVoiceDictationController } = await import('./VoiceDictationController');
    const { createLocalVoiceCaptureOwner } = await import('@/voice/runtime/input/LocalVoiceCaptureOwner');
    const { createSherpaStreamingSttController } = await import('@/voice/input/SherpaStreamingSttController');
    const { createNativeMicSession } = await import('@/voice/runtime/mic/NativeMicSession');
    const { resolveVoiceDictationFailureTranslationKey, voiceDictationFailureNeedsSetup } = await import('./voiceDictationErrorCopy');
    const { ensureModelPackInstalled } = await import('@/voice/modelPacks/installer.native');

    storageBoundary.platformOs = 'web';
    const pcm = createNativeVoicePcmCaptureHarness(false);
    storageBoundary.capture = pcm.capture;
    storageBoundary.createStreamingRecognizer.mockClear();
    dictationFs = createMemFs();
    onTestFinished(async () => {
      storageBoundary.platformOs = 'ios';
      storageBoundary.capture = null;
      await pcm.capture.dispose();
      await pcm.coordinator.dispose();
    });

    // Install the recovery pack through the real installer with a memory filesystem and download boundary.
    const bytes = new Uint8Array([1]);
    const manifest = { packId: phonePack, kind: 'stt_sherpa', model: 'zipformer_transducer', version: 'v1',
      files: [{ path: 'model.onnx', url: 'https://example.com/model.onnx', sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex') }] };
    const fetchImpl: typeof fetch = async input => new URL(String(input)).pathname.endsWith('manifest.json')
      ? Response.json(manifest) : new Response(bytes);
    await ensureModelPackInstalled({ packId: phonePack, mode: 'download_if_missing',
      manifestUrl: 'https://example.com/manifest.json', timeoutMs: null, signal: new AbortController().signal },
      { fs: dictationFs.fs, fetch: fetchImpl, download: createMemNativeDownload(dictationFs.fs, fetchImpl) });

    let voice: VoiceSettings = { ...voiceSettingsDefaults, dictation: { ...voiceSettingsDefaults.dictation, language: 'en' } };
    const setVoice = vi.fn((next: VoiceSettings) => { voice = next; });
    const recover = vi.fn();
    const page = () => <DictationSettingsSection voice={voice} setVoice={setVoice} executionMachineId="dictation-machine"
      localAvailability={localAvailability} onRecoveryAction={recover} />;
    const { tree } = await renderScreen(page());
    await act(async () => { findRenderedItem(tree, 'settings.voice.dictation.engine.local_neural').props.onPress(); });
    expect(voice.dictation.stt.localNeural).toMatchObject({ assetId: parakeet, execution: 'auto' });

    const webSaved = JSON.stringify(voice);
    voice = voiceSettingsParse(JSON.parse(webSaved));
    const language = voice.dictation.language;
    setVoice.mockClear();
    storageBoundary.platformOs = 'ios';
    await act(async () => { tree.update(page()); });
    expect(dictationCardReadiness(tree)).toMatchObject({ reasonKey: 'voice.readiness.model_incompatible', recoveryAction: 'install_model' });
    await act(async () => { dictationRecoverActions(tree)[0]!.props.onPress(); });
    expect(recover).toHaveBeenCalledWith('install_model');
    const modelPicker = () => tree.root.findAll(node => node.props.itemTrigger?.title === t('settingsVoice.local.localNeuralStt.modelPack.title'))[0]!.props;
    expect(modelPicker().selectedId).toBe(parakeet);
    expect(modelPicker().items).toContainEqual(expect.objectContaining({ id: phonePack }));
    expect(setVoice).not.toHaveBeenCalled();

    const getSettings = () => ({ voice });
    const capture = createLocalVoiceCaptureOwner({ getSettings, onCaptureStarted: () => {},
      onCaptureError: error => controller.reportCaptureError(error) },
      { createSherpaSttController: createSherpaStreamingSttController, createLiveMicSession: () => createNativeMicSession() });
    const unexpected = async (): Promise<never> => { throw new Error('Expected native live Dictation'); };
    const controller = createVoiceDictationController({ getSettings, captureOwner: {
      startCapture: args => args.provider === 'hosted' ? unexpected() : capture.startCapture({ ...args, provider: args.provider }),
      stopCapture: args => args.provider === 'hosted' ? unexpected() : capture.stopCapture({ ...args, provider: args.provider }),
      stopSession: sessionId => capture.stopSession(sessionId),
    }, transcribeRecordedAudio: unexpected, measureRecordedAudioBytes: unexpected, deleteRecordedAudio: unexpected });
    try {
      await controller.toggle('composer');
      const failure = controller.getSnapshot().failure;
      expect(failure?.reason).toBe('model_incompatible');
      expect(resolveVoiceDictationFailureTranslationKey(failure!.reason)).toBe('voice.readiness.model_incompatible');
      expect(voiceDictationFailureNeedsSetup(failure!.reason)).toBe(true);
      expect(storageBoundary.createStreamingRecognizer).not.toHaveBeenCalled();
      expect(setVoice).not.toHaveBeenCalled();

      await act(async () => { modelPicker().onSelect(phonePack); });
      expect(setVoice).toHaveBeenCalledOnce();
      expect(voice.dictation.stt.localNeural).toMatchObject({ assetId: phonePack, execution: 'auto' });
      expect(voice.dictation.language).toBe(language);
      await controller.toggle('composer');
      expect(controller.getSnapshot().status).toBe('listening');
      expect(storageBoundary.createStreamingRecognizer).toHaveBeenCalledWith(expect.objectContaining({
        assetsDir: `/docs/happier/voice/modelPacks/${phonePack}`,
        language,
      }));
    } finally {
      await controller.cancel();
    }

    voice = voiceSettingsParse(JSON.parse(webSaved));
    voice = { ...voice, dictation: { ...voice.dictation, stt: { ...voice.dictation.stt,
      localNeural: { ...voice.dictation.stt.localNeural, execution: 'daemon' } } } };
    setVoice.mockClear();
    await act(async () => { tree.update(page()); });
    expect(modelPicker().selectedId).toBe(parakeet);
    expect(modelPicker().items).toContainEqual(expect.objectContaining({ id: parakeet }));
    expect(dictationCardReadiness(tree)?.reasonKey).not.toBe('voice.readiness.model_incompatible');
    expect(setVoice).not.toHaveBeenCalled();
  });

  it('keeps a fresh daemon Dictation choice on its current engine while Account speech policy is off', async () => {
    storageBoundary.platformOs = 'web';
    onTestFinished(() => { storageBoundary.platformOs = 'ios'; });
    expect(voiceSettingsDefaults.dictation.stt.localNeural.assetId).toBeNull();
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    const setVoice = vi.fn();
    const screen = await renderScreen(<DictationSettingsSection
      voice={voiceSettingsDefaults}
      setVoice={setVoice}
      executionMachineId="dictation-machine"
      localAvailability={{ ...localAvailability, daemon: { ...localAvailability.daemon, featureEnabled: false } }}
    />);
    const row = findRenderedItem(screen.tree, 'settings.voice.dictation.engine.local_neural');
    await act(async () => { row.props.onPress?.(); });
    expect(setVoice).not.toHaveBeenCalled();
    expect(row.props.disabled).toBe(true);

    await act(async () => {
      screen.tree.update(<DictationSettingsSection
        voice={voiceSettingsDefaults}
        setVoice={setVoice}
        executionMachineId="dictation-machine"
        localAvailability={{ ...localAvailability, daemon: { ...localAvailability.daemon, modelState: 'missing' } }}
      />);
    });
    const enabledRow = findRenderedItem(screen.tree, 'settings.voice.dictation.engine.local_neural');
    expect(enabledRow.props.disabled).toBe(false);
    await act(async () => { enabledRow.props.onPress?.(); });
    expect(setVoice).toHaveBeenCalledOnce();
    expect(setVoice.mock.calls[0]?.[0].dictation.stt.localNeural.assetId)
      .toBe('sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8');
  });

  it('keeps native-device Dictation setup selectable when daemon speech policy is off', async () => {
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    const setVoice = vi.fn();
    const screen = await renderScreen(<DictationSettingsSection
      voice={voiceSettingsDefaults}
      setVoice={setVoice}
      executionMachineId={null}
      localAvailability={{ ...localAvailability, daemon: { ...localAvailability.daemon, featureEnabled: false } }}
    />);
    const row = findRenderedItem(screen.tree, 'settings.voice.dictation.engine.local_neural');
    expect(row.props.disabled).toBe(false);
    await act(async () => { row.props.onPress?.(); });
    expect(setVoice).toHaveBeenCalledOnce();
    expect(setVoice.mock.calls[0]?.[0].dictation.stt.localNeural.assetId)
      .toBe('sherpa-onnx-streaming-zipformer-en-2023-06-26');
  });

  it('seeds an external provider default envelope atomically with an explicit Dictation selection', async () => {
    registerExternalDictationSttProvider();
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    const setVoice = vi.fn();
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<DictationSettingsSection
        voice={voiceSettingsDefaults}
        setVoice={setVoice}
        executionMachineId={null}
        localAvailability={localAvailability}
      />);
      registerStandardCleanupTarget(tree);
    });

    await act(async () => {
      findRenderedItem(tree, `settings.voice.dictation.engine.${encodeURIComponent(EXTERNAL_DICTATION_STT_PROVIDER_ID)}`).props.onPress();
    });

    expect(setVoice).toHaveBeenCalledOnce();
    expect(setVoice).toHaveBeenCalledWith(expect.objectContaining({
      dictation: expect.objectContaining({
        sttBinding: 'explicit',
        stt: expect.objectContaining({ provider: EXTERNAL_DICTATION_STT_PROVIDER_ID }),
      }),
      providers: expect.objectContaining({
        [EXTERNAL_DICTATION_STT_PROVIDER_ID]: {
          schemaVersion: 2,
          config: { model: 'acme-default' },
        },
      }),
    }));
  });

  it.each([
    ['an invalid current-version', { schemaVersion: 2, config: { model: 42 } }],
    ['a future-version', { schemaVersion: 3, config: { model: 'future', addedByFutureVersion: true } }],
  ])('does not overwrite %s external provider envelope when selecting Dictation', async (_case, envelope) => {
    registerExternalDictationSttProvider();
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    const voice = voiceSettingsParse({
      ...voiceSettingsDefaults,
      providers: {
        ...voiceSettingsDefaults.providers,
        [EXTERNAL_DICTATION_STT_PROVIDER_ID]: envelope,
      },
    });
    const setVoice = vi.fn();
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<DictationSettingsSection
        voice={voice}
        setVoice={setVoice}
        executionMachineId={null}
        localAvailability={localAvailability}
      />);
      registerStandardCleanupTarget(tree);
    });

    await act(async () => {
      findRenderedItem(tree, `settings.voice.dictation.engine.${encodeURIComponent(EXTERNAL_DICTATION_STT_PROVIDER_ID)}`).props.onPress();
    });

    expect(setVoice).toHaveBeenCalledOnce();
    expect(setVoice.mock.calls[0]?.[0].providers[EXTERNAL_DICTATION_STT_PROVIDER_ID]).toEqual(envelope);
  });

  it('keeps one Dictation language override when Dictation follows Local Voice', async () => {
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    const { OverlayPortalHost, OverlayPortalProvider, Popover } = await import('@/components/ui/popover');
    const localDirect = readLocalDirectVoiceSettings(voiceSettingsDefaults);
    const localConversation = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const voice = writeLocalConversationVoiceSettings(writeLocalDirectVoiceSettings({
      ...voiceSettingsDefaults,
      providerId: 'local_direct',
    }, {
      ...localDirect,
      stt: {
        ...localDirect.stt,
        provider: 'local_neural',
        localNeural: { ...localDirect.stt.localNeural, language: 'en' },
      },
    }), {
      ...localConversation,
      stt: {
        ...localConversation.stt,
        provider: 'happier.voice.openai-compat/stt',
      },
    });
    const dictationVoice = {
      ...voice,
      dictation: {
        ...voice.dictation,
        sttBinding: 'same_as_local' as const,
      },
    };
    const voiceChanged = createDeferred<void>();
    const setVoice = vi.fn<React.ComponentProps<typeof DictationSettingsSection>['setVoice']>(() => { voiceChanged.resolve(); });
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<OverlayPortalProvider><DictationSettingsSection
        voice={dictationVoice}
        setVoice={setVoice}
        executionMachineId={null}
        localAvailability={localAvailability}
      /><OverlayPortalHost /></OverlayPortalProvider>);
      registerStandardCleanupTarget(tree);
    });

    expect(findRenderedItem(tree, 'settings.voice.dictation.engine.same_as_local').props.checked).toBe(true);
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const recognitionLanguage = tree.root.findAllByType(DropdownMenu).filter(node =>
      Array.isArray(node.props.items) && node.props.items.some((item: { id: string }) => item.id === '__custom__' || item.id === 'automatic'));
    expect(recognitionLanguage).toHaveLength(1);
    const languageTriggers = recognitionLanguage[0]!.findAll((node) => String(node.type) === 'Pressable'
      && node.props.accessibilityState?.expanded === false);
    expect(languageTriggers).toHaveLength(1);
    await act(async () => {
      languageTriggers[0]!.props.onPress();
    });
    await flushHookEffects({ cycles: 1, turns: 6, frames: 1 });
    expect(tree.root.findByType(Popover).props.open).toBe(true);
    // The native menu uses the shared phone sheet, which does not measure an
    // anchor. Selection through its real portal is the observable contract.
    const portalHost = tree.root.findByType(OverlayPortalHost);
    const frenchChoice = portalHost.findAll((node) => String(node.type) === 'Pressable' && node.props.testID === 'dropdown-option-fr-FR'
      && typeof node.props.onPress === 'function')[0];
    if (!frenchChoice) throw new Error('Missing French choice in native portal');
    await act(async () => {
      frenchChoice.props.onPress();
    });
    await flushHookEffects({ cycles: 1, turns: 6, frames: 1 });
    expect(tree.root.findAllByType(Popover)).toHaveLength(0);
    await voiceChanged.promise;
    expect(setVoice).toHaveBeenCalledOnce();
    expect(setVoice.mock.calls[0]![0].dictation.language).toBe('fr-FR');
    expect(setVoice.mock.calls[0]![0].dictation.sttBinding).toBe('same_as_local');
    expect(readLocalDirectVoiceSettings(setVoice.mock.calls[0]![0])).toEqual(readLocalDirectVoiceSettings(dictationVoice));
    expect(readLocalConversationVoiceSettings(setVoice.mock.calls[0]![0]).stt.provider)
      .toBe('happier.voice.openai-compat/stt');
    expect(readLocalConversationVoiceSettings(setVoice.mock.calls[0]![0])).toEqual(readLocalConversationVoiceSettings(dictationVoice));
  });

  it('saves the Hosted Dictation language in Account settings', async () => {
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const { OverlayPortalHost, OverlayPortalProvider } = await import('@/components/ui/popover');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const { useVoiceSettingsMutable } = await import('@/voice/settings/useVoiceSettingsMutable');
    const account = await createVoiceSettingsAccountTestHarness(settingsParse({
      voice: { dictation: { sttBinding: 'hosted', language: 'en-US' } },
    }));
    onTestFinished(() => account.dispose());

    function HostedDictationSettings() {
      const [voice, setVoice] = useVoiceSettingsMutable();
      return <OverlayPortalProvider>
        <DictationSettingsSection voice={voice} setVoice={setVoice} executionMachineId={null} localAvailability={localAvailability} />
        <OverlayPortalHost />
      </OverlayPortalProvider>;
    }

    const { tree } = await renderScreen(<HostedDictationSettings />);
    const languageMenu = () => tree.root.findAllByType(DropdownMenu).find(node =>
      Array.isArray(node.props.items) && node.props.items.some((item: { id: string }) => item.id === 'automatic'));
    expect(languageMenu()?.props.selectedId).toBe('en-US');
    const trigger = languageMenu()!.find(node => String(node.type) === 'Pressable'
      && node.props.accessibilityState?.expanded === false);
    await act(async () => { trigger.props.onPress(); });
    await flushHookEffects({ cycles: 1, turns: 6, frames: 1 });
    const frenchChoice = tree.root.findByType(OverlayPortalHost).findAll(node =>
      String(node.type) === 'Pressable' && node.props.testID === 'dropdown-option-fr-FR'
      && typeof node.props.onPress === 'function')[0];
    if (!frenchChoice) throw new Error('Missing French choice in native portal');
    await act(async () => { frenchChoice.props.onPress(); });
    await waitForTestEvent(account.subscribe, () => account.persistedSettings.voice.dictation.language, value => value === 'fr-FR');
    expect(account.persistedSettings.voice.dictation).toMatchObject({ language: 'fr-FR', sttBinding: 'hosted' });
    expect(languageMenu()?.props.selectedId).toBe('fr-FR');
  });

  it('presents an unset Dictation language as Automatic, never as nothing chosen', async () => {
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    for (const language of [null, '']) {
      let tree!: ReturnType<typeof create>;
      await act(async () => {
        tree = create(<DictationSettingsSection
          voice={{ ...voiceSettingsDefaults, dictation: { ...voiceSettingsDefaults.dictation, language } }}
          setVoice={vi.fn()}
          executionMachineId={null}
          localAvailability={localAvailability}
        />);
        registerStandardCleanupTarget(tree);
      });
      const languageMenu = tree.root.findAllByType(DropdownMenu).find((node) =>
        Array.isArray(node.props.items) && node.props.items.some((item: { id: string }) => item.id === 'automatic'));
      expect(languageMenu?.props.selectedId).toBe('automatic');
    }
  });

  it('names a stored base language tag ("en") instead of reading as nothing chosen', async () => {
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<DictationSettingsSection
        voice={{ ...voiceSettingsDefaults, dictation: { ...voiceSettingsDefaults.dictation, language: 'en' } }}
        setVoice={vi.fn()}
        executionMachineId={null}
        localAvailability={localAvailability}
      />);
      registerStandardCleanupTarget(tree);
    });
    const languageMenu = tree.root.findAllByType(DropdownMenu).find((node) =>
      Array.isArray(node.props.items) && node.props.items.some((item: { id: string }) => item.id === 'automatic'));
    const selected = languageMenu?.props.items.find((item: { id: string }) => item.id === languageMenu.props.selectedId);
    expect(selected?.title).toMatch(/English/);
  });

  it('renders only the explicitly selected provider details and checks readiness passively', async () => {
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    const voice = {
      ...voiceSettingsDefaults,
      dictation: {
        ...voiceSettingsDefaults.dictation,
        sttBinding: 'explicit' as const,
        stt: {
          ...voiceSettingsDefaults.dictation.stt,
          provider: 'device' as const,
        },
      },
    };
    const setVoice = vi.fn();
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<DictationSettingsSection
        voice={voice}
        setVoice={setVoice}
        executionMachineId={null}
        localAvailability={localAvailability}
      />);
      registerStandardCleanupTarget(tree);
    });

    expect(findRenderedItem(tree, 'settings.voice.dictation.engine.device').props.checked).toBe(true);
    const { getLocalSttProviderSpec } = await import('@/voice/settings/panels/localStt/providers/registry');
    const device = getLocalSttProviderSpec('device');
    const neural = getLocalSttProviderSpec('local_neural');
    if (!device || !neural) throw new Error('expected built-in speech engines');
    if (!neural.Settings) throw new Error('expected neural speech options');
    expect(tree.root.findAllByType(neural.Settings)).toHaveLength(0);
    // Device speech has no options, so no empty options section titled after it renders; unselected
    // neural/endpoint detail is absent.
    expect(tree.root.findAll((node) => node.props.title === device.title && typeof node.props.description === 'string')).toHaveLength(0);
    expect(tree.root.findAll(node => node.props.fieldTestID === 'settings.voice.localNeuralStt.language.custom.field'
      || (typeof node.props.testID === 'string' && node.props.testID.startsWith('voice-speech-setting:')))).toHaveLength(0);
    await act(async () => {
    });
    expect(dictationCardReadiness(tree)?.status).toBe('ready');
    expect(tree.root.findAll((node) => node.props.testID === 'settings.voice.dictation.readiness')).toHaveLength(0);
    expect(setVoice).not.toHaveBeenCalled();
  });

  it('says in each engine row, in one word, whether it is ready or needs setup before it can be chosen', async () => {
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    const voice = {
      ...voiceSettingsDefaults,
      dictation: {
        ...voiceSettingsDefaults.dictation,
        sttBinding: 'explicit' as const,
        stt: { ...voiceSettingsDefaults.dictation.stt, provider: 'device' as const },
      },
    };
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<DictationSettingsSection
        voice={voice}
        setVoice={vi.fn()}
        executionMachineId={null}
        localAvailability={localAvailability}
      />);
      registerStandardCleanupTarget(tree);
    });
    const { t } = await import('@/text');
    const list = tree.root.findAll((node) => node.props?.accessibilityLabel === t('settingsVoice.pages.dictation.engineTitle')
      && Array.isArray(node.props?.options))[0]!;
    const tag = (id: string) => list.props.options.find((option: { id: string }) => option.id === id)?.trailing;
    // The OpenAI-compatible endpoint has no address yet: the same readiness owner as the chosen row's facts says it
    // needs setup; what it needs and the fix open in its row once chosen (lab v12).
    expect(tag('happier.voice.openai-compat/stt')).toBe(t('voice.readiness.short.needsSetup'));
    expect(tag('device')).toBe(t('settingsVoice.pages.pipeline.ready'));
    // Ready, and with no option of its own: the chosen row keeps its height too.
    expect(list.props.options.find((option: { id: string }) => option.id === 'device').detail).toBeUndefined();
    // Unchosen rows open nothing.
    expect(list.props.options.filter((option: { detail?: unknown }) => option.detail !== undefined).every(
      (option: { id: string }) => option.id === list.props.value)).toBe(true);
  });

  it.each([false, true])('checks the exact selected native Local Neural pack on open and recovers a failed read (%s)', async failFirstRead => {
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    const localDirect = readLocalDirectVoiceSettings(voiceSettingsDefaults);
    const localConversation = readLocalConversationVoiceSettings(voiceSettingsDefaults);
    const withDirectPack = writeLocalDirectVoiceSettings({
      ...voiceSettingsDefaults,
      providerId: 'local_direct',
    }, {
      ...localDirect,
      stt: {
        ...localDirect.stt,
        provider: 'local_neural',
        localNeural: {
          ...localDirect.stt.localNeural,
          assetId: 'selected-direct-pack',
          execution: 'device',
        },
      },
    });
    const voice = writeLocalConversationVoiceSettings(withDirectPack, {
      ...localConversation,
      stt: {
        ...localConversation.stt,
        provider: 'local_neural',
        localNeural: {
          ...localConversation.stt.localNeural,
          assetId: 'unselected-conversation-pack',
          execution: 'device',
        },
      },
    });
    dictationFs = createMemFs();
    const bytes = new Uint8Array([1]);
    const manifest = { packId: 'selected-direct-pack', kind: 'stt_sherpa', model: 'zipformer', version: 'v1',
      files: [{ path: 'model.onnx', url: 'https://example.com/model.onnx', sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex') }] };
    const fetchImpl: typeof fetch = async input => new URL(String(input)).pathname.endsWith('manifest.json')
      ? Response.json(manifest) : new Response(bytes);
    const { ensureModelPackInstalled } = await import('@/voice/modelPacks/installer.native');
    await ensureModelPackInstalled({ packId: manifest.packId, mode: 'download_if_missing',
      manifestUrl: 'https://example.com/manifest.json', timeoutMs: null, signal: new AbortController().signal },
      { fs: dictationFs.fs, fetch: fetchImpl, download: createMemNativeDownload(dictationFs.fs, fetchImpl) });
    let settleModelReadiness!: () => void;
    const pendingModelReadiness = new Promise<void>(resolve => { settleModelReadiness = resolve; });
    const readMetadata = dictationFs.fs.File.prototype.text;
    const metadataReads: string[] = [];
    const readBoundary = vi.spyOn(dictationFs.fs.File.prototype, 'text').mockImplementation(async function (this: { uri: string }) {
      metadataReads.push(this.uri);
      await pendingModelReadiness;
      if (failFirstRead && metadataReads.length === 1) throw new Error('device storage temporarily unavailable');
      return readMetadata.call(this);
    });
    onTestFinished(() => { readBoundary.mockRestore(); });
    const setVoice = vi.fn();
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<DictationSettingsSection
        voice={{
          ...voice,
          dictation: {
            ...voice.dictation,
            sttBinding: 'same_as_local',
          },
        }}
        setVoice={setVoice}
        executionMachineId={null}
        localAvailability={localAvailability}
      />);
      registerStandardCleanupTarget(tree);
    });

    // Always-on card readiness: opening the page runs the passive check; there is no "Check setup" row.
    expect(tree.root.findAll((node) => node.props.testID === 'settings.voice.dictation.checkSetup')).toHaveLength(0);
    expect(metadataReads).toEqual(['file:///docs/happier/voice/modelPacks/selected-direct-pack/pack.json']);
    // A re-render while it is pending shares the check in flight.
    await act(async () => {
      tree.update(<DictationSettingsSection
        voice={{ ...voice, dictation: { ...voice.dictation, sttBinding: 'same_as_local' } }}
        setVoice={setVoice}
        executionMachineId={null}
        localAvailability={localAvailability}
      />);
    });
    expect(metadataReads).toEqual(['file:///docs/happier/voice/modelPacks/selected-direct-pack/pack.json']);

    await act(async () => {
      settleModelReadiness();
      await Promise.resolve();
    });

    if (failFirstRead) {
      expect(dictationCardReadiness(tree)).toMatchObject({ reasonKey: 'voice.readiness.model_unknown', recoveryAction: 'retry' });
      const recover = tree.root.findAll(node => typeof node.props.testID === 'string'
        && node.props.testID.startsWith('settings.voice.dictation.pipeline.')
        && node.props.testID.endsWith('.recover') && typeof node.props.onPress === 'function')[0]!;
      await act(async () => recover.props.onPress());
    }
    expect(dictationCardReadiness(tree)?.status).toBe('ready');
    expect(setVoice).not.toHaveBeenCalled();
  });

  it('renders unsupported web Device Dictation as unavailable from passive support facts', async () => {
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    storageBoundary.platformOs = 'web';
    onTestFinished(() => {
      storageBoundary.platformOs = 'ios';
    });
    const voice = {
      ...voiceSettingsDefaults,
      dictation: {
        ...voiceSettingsDefaults.dictation,
        sttBinding: 'explicit' as const,
        stt: {
          ...voiceSettingsDefaults.dictation.stt,
          provider: 'device' as const,
        },
      },
    };
    const setVoice = vi.fn();
    const onRecoveryAction = vi.fn();
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<DictationSettingsSection
        voice={voice}
        setVoice={setVoice}
        executionMachineId={null}
        localAvailability={{
          ...localAvailability,
          browserSpeech: {
            support: 'unavailable',
            onDevice: 'unsupported',
          },
        }}
        onRecoveryAction={onRecoveryAction}
      />);
      registerStandardCleanupTarget(tree);
    });

    await act(async () => {
    });

    expect(dictationCardReadiness(tree)).toMatchObject({ reasonKey: 'voice.readiness.device_stt_unavailable', recoveryAction: 'switch_provider' });
    await act(async () => {
      dictationRecoverActions(tree)[0]!.props.onPress();
    });
    expect(onRecoveryAction).toHaveBeenCalledWith('switch_provider');
    expect(setVoice).not.toHaveBeenCalled();

    await act(async () => {
      tree.update(<DictationSettingsSection
        voice={voice}
        setVoice={setVoice}
        executionMachineId={null}
        localAvailability={{
          ...localAvailability,
          browserSpeech: {
            support: 'unavailable',
            onDevice: 'unsupported',
          },
        }}
      />);
    });
    expect(dictationRecoverActions(tree)).toHaveLength(0);
  });

  it('returns switch-provider recovery focus to the provider control on every activation', async () => {
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    storageBoundary.platformOs = 'web';
    providerFocus.mockClear();
    onTestFinished(() => {
      storageBoundary.platformOs = 'ios';
      providerFocus.mockClear();
    });
    const voice = {
      ...voiceSettingsDefaults,
      dictation: {
        ...voiceSettingsDefaults.dictation,
        sttBinding: 'explicit' as const,
        stt: {
          ...voiceSettingsDefaults.dictation.stt,
          provider: 'device' as const,
        },
      },
    };
    const onRecoveryAction = vi.fn();
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<DictationSettingsSection
        voice={voice}
        setVoice={vi.fn()}
        executionMachineId={null}
        localAvailability={{
          ...localAvailability,
          browserSpeech: {
            support: 'unavailable',
            onDevice: 'unsupported',
          },
        }}
        onRecoveryAction={onRecoveryAction}
      />, { createNodeMock: (node) => node.props && typeof node.props === 'object' && 'testID' in node.props
        && node.props.testID === 'settings.voice.dictation.engines'
        ? { focus: providerFocus } : null });
      registerStandardCleanupTarget(tree);
    });
    await act(async () => {
    });

    const recovery = dictationRecoverActions(tree)[0]!;
    await act(async () => {
      recovery.props.onPress();
      recovery.props.onPress();
    });

    expect(providerFocus).toHaveBeenCalledTimes(2);
    expect(onRecoveryAction).toHaveBeenNthCalledWith(1, 'switch_provider');
    expect(onRecoveryAction).toHaveBeenNthCalledWith(2, 'switch_provider');
  });

  it('explains when daemon-backed Dictation has no policy-allowed heavy-audio route', async () => {
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    storageBoundary.platformOs = 'web';
    onTestFinished(() => {
      storageBoundary.platformOs = 'ios';
    });
    const voice = {
      ...voiceSettingsDefaults,
      dictation: {
        ...voiceSettingsDefaults.dictation,
        sttBinding: 'explicit' as const,
        stt: {
          ...voiceSettingsDefaults.dictation.stt,
          provider: 'local_neural' as const,
          localNeural: {
            ...voiceSettingsDefaults.dictation.stt.localNeural,
            execution: 'daemon' as const,
          },
        },
      },
    };
    const setVoice = vi.fn();
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<DictationSettingsSection
        voice={voice}
        setVoice={setVoice}
        executionMachineId="machine-online"
        localAvailability={{
          ...localAvailability,
          daemon: {
            ...localAvailability.daemon,
            route: 'relay_disabled',
          },
        }}
      />);
      registerStandardCleanupTarget(tree);
    });

    await act(async () => {
    });

    expect(dictationCardReadiness(tree)).toMatchObject({ reasonKey: 'voice.readiness.daemon_relay_disabled', recoveryAction: 'switch_provider' });
    expect(setVoice).not.toHaveBeenCalled();
  });

  it('reprojects checked credential readiness after the selected secret is removed', async () => {
    const { DictationSettingsSection } = await import('./DictationSettingsSection');
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const voice = {
      ...voiceSettingsDefaults,
      dictation: {
        ...voiceSettingsDefaults.dictation,
        sttBinding: 'explicit' as const,
        stt: {
          ...voiceSettingsDefaults.dictation.stt,
          provider: 'happier.voice.google/gemini-stt' as const,
        },
      },
    };
    const entry = createDefaultVoiceProviderRegistry()
      .get('happier.voice.google/gemini-stt');
    if (entry?.kind !== 'voice.speech-engine.v1' || entry.declaration?.kind !== 'speech') {
      throw new Error('Expected Gemini STT declaration');
    }
    const declaration = entry.declaration;
    const account = await createVoiceSettingsAccountTestHarness(settingsParse({ voice }));
    onTestFinished(account.dispose);
    const ready = await withVoiceSettingsCredentialResource(account, {
      settings: account.settings, declaration, pluginId: entry.pluginId,
      resourceId: 'google-stt-secret', machineId: 'machine-online',
    });
    account.replaceSettings(ready, { version: (storage.getState().settingsVersion ?? 0) + 1 });
    const subject = { kind: 'credential_access_disclosure', contribution: { pluginId: 'happier.voice.google', localId: 'gemini-stt' },
      credentialSlotId: 'api_key', purpose: declaration.credentials!.slot.purpose,
      accessDeclarationDigest: 'b'.repeat(64), selectedAuthorityDigest: 'c'.repeat(64), selectedRawAccessDigest: 'd'.repeat(64) };
    const authoritySource = { kind: 'machine_installation', machineId: 'machine-online', installationId: 'installation-1' };
    const inspection = DaemonVoiceClientRawCredentialAuthorizationInspectResponseV1Schema.parse({ ok: true,
      authorization: { pluginId: 'happier.voice.google', capability: 'credentials.materialize.raw', targetScope: { kind: 'account' }, grantRequirement: 'linked',
        subject, authoritySource, disclosures: [{ sourceClass: { kind: 'savedSecret', secretKinds: ['apiKey'] },
          realm: 'daemon', phase: 'speech', materialization: 'httpHeaders', origin: 'https://generativelanguage.googleapis.com', destination: 'x-goog-api-key' }] },
      review: { plugin: { id: 'happier.voice.google', name: 'Google', version: '1.0.0' }, package: { identity: 'happier.voice.google' },
        distribution: { kind: 'bundled' }, publisher: { status: 'bundled_first_party', identity: 'Happier' },
        contribution: { identity: subject.contribution, name: 'Gemini STT' },
        credentialSlot: { id: 'api_key', name: 'API key', purpose: declaration.credentials!.slot.purpose } },
    });
    if (!inspection.ok) throw new Error('Expected admitted raw credential inspection fixture');
    daemonResponse.mockImplementation(async (method, payload) => {
      if (method !== RPC_METHODS.DAEMON_VOICE_CLIENT_RAW_CREDENTIAL_AUTHORIZATION_INSPECT) throw new Error(`Unexpected Dictation RPC: ${method}`);
      const request = DaemonVoiceClientRawCredentialAuthorizationRequestV1Schema.parse(payload);
      expect(request.contribution).toEqual(subject.contribution);
      expect(request.rawGrant).toMatchObject({ realm: 'daemon', phase: 'speech' });
      return inspection;
    });
    const originalRequest = account.request.getMockImplementation()!;
    account.request.mockImplementation(async (url, init) => {
      const path = new URL(String(url)).pathname;
      const machine = { ...createPlainMachineRowFixture({ id: 'machine-online', accountId: account.scope.accountId }),
        installationId: 'installation-1' };
      if (path === '/v1/machines') return Response.json([machine]);
      if (path === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
        id => id === machine.id ? machine : null);
      if (path === '/v1/machines/machine-online') return Response.json({ machine });
      return originalRequest(url, init);
    });
    storage.getState().applyMachines([createMachineFixture({ id: 'machine-online', activeAt: Date.now(),
      storageMode: 'plain', access: createPlainMachineRowFixture({ id: 'machine-online', accountId: account.scope.accountId }).access,
    })], true, { sourceServerId: account.scope.serverId });
    await refreshSavedSecretCatalog(account.scope);
    const setVoice = vi.fn();
    let commits = 0;
    const render = (nextVoice: typeof ready.voice) => <React.Profiler id="dictation" onRender={() => { commits += 1; }}><DictationSettingsSection
      voice={nextVoice}
      setVoice={setVoice}
      executionMachineId="machine-online"
      localAvailability={localAvailability}
    /></React.Profiler>;
    const screen = await renderScreen(render(account.settings.voice));
    const tree = screen.tree;
    await flushHookEffects();
    expect(storage.getState().settings.voiceSettingsV1.credentialBindings).toEqual(ready.voiceSettingsV1.credentialBindings);
    await waitForTestEvent(screen.subscribe, () => dictationCardReadiness(tree), readiness => readiness?.status === 'ready');
    expect(dictationCardReadiness(tree)?.status).toBe('ready');
    const initialCommits = commits;
    const initialInspections = daemonResponse.mock.calls.length;
    for (let index = 0; index < 20; index += 1) {
      await act(async () => { storage.setState(state => ({
        settings: { ...state.settings, analyticsOptOut: !state.settings.analyticsOptOut },
        settingsVersion: (state.settingsVersion ?? 0) + 1,
      })); });
    }
    expect(commits - initialCommits).toBe(0);
    expect(daemonResponse.mock.calls.length - initialInspections).toBe(0);
    expect(account.resources).toHaveLength(1);
    account.resources.splice(0);
    await act(async () => {
      await refreshSavedSecretCatalog(account.scope);
    });

    expect(dictationCardReadiness(tree)).toMatchObject({ reasonKey: 'voice.readiness.credential_missing', recoveryAction: 'configure_credential' });
    expect(setVoice).not.toHaveBeenCalled();
  });
});
