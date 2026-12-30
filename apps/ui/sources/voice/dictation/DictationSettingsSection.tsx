import * as React from 'react';
import type { VoiceExecutionMachineSelection } from '@/voice/settings/executionMachine';
import { Platform, View } from 'react-native';

import {
  VoiceRuntimePlatformSchema,
  type VoiceRuntimePlatform,
} from '@happier-dev/protocol/voice/realtime/capabilities';
import { useUnistyles } from 'react-native-unistyles';

import { getLanguageDisplayNameForCode, LANGUAGES } from '@/constants/Languages';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Item } from '@/components/ui/lists/Item';
import { FieldCardRowsContext } from '@/components/ui/lists/listPresentation';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { VOICE_DICTATION_SETTINGS } from '@/voice/settings/voiceSettingsDeclarations';
import { useVoiceSettingsSearchPrerequisite } from '@/voice/settings/VoiceSettingsSearchPrerequisite';
import { getVoiceContributedSettingRefs, useVoiceContributedSettingsDeclarations } from '@/voice/settings/useVoiceContributedSettingRefs';
import { getVoiceLocalNeuralSttSettingRefs } from '@/voice/settings/useVoiceSttSettingRefs';
import { restoreFocusToBestTarget } from '@/keyboard/focusReturn';
import { useAccountPlanValue, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import {
  type VoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import { useSetting } from '@/sync/domains/state/storage';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { getPreferredLanguage, t, tLoose } from '@/text';
import {
  getLocalSttProviderSpec,
  useLocalSttProviderSpecs,
} from '@/voice/settings/panels/localStt/providers/registry';
import type {
  VoiceDaemonRouteDiagnosticReason,
  VoiceProviderLocalAvailability,
} from '@/voice/settings/voiceProviderLocalAvailability';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { useVoiceProviderDeclarationDemand } from '@/voice/registry/useVoiceProviderDeclarationDemand';
import { translateVoiceReadiness } from '@/voice/settings/panels/voiceProviderReadinessPresentation';
import { applyVoiceDictationEngineChoice } from '@/voice/registry/providerSelection';
import { resolveVoiceDictationSttSource } from '@happier-dev/protocol/voice/settings/providerSelection';
import { resolveLocalNeuralExecutionPolicy } from '@/voice/runtime/daemonInference/daemonVoiceInferencePolicy';
import type { VoiceReadinessFact, VoiceRoleReadiness } from '@/voice/registry/readiness';
import { resolveLocalVoiceAdapterSettings } from '@/voice/local/localVoiceSettings';
import { inspectVoiceDictationSettingsReadiness, projectVoiceRawSpeechReadinessTargets } from '@/voice/settings/voiceProviderReadinessInspection';

import {
  voiceDictationSettingsDefaults,
} from './voiceDictationSettings';
import {
  resolveVoiceDictationNativeLocalNeuralModelSelection,
  resolveVoiceDictationReadiness,
} from './voiceDictationReadiness';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { useVoiceExecutionMachinePresentation } from '@/voice/credentials/useExecutionMachinePresentation';
import type { VoiceSettingsRetryFact } from '@/voice/settings/voiceSettingsRecovery';
import { VoicePipelineView } from '@/voice/settings/pipeline/VoicePipelineView';
import { presentVoicePipeline, resolveVoiceReadinessTone, resolveVoiceReadinessWord } from '@/voice/settings/pipeline/presentVoicePipeline';
import { buildVoiceDictationPipeline } from '@/voice/settings/pipeline/voicePipelineSteps';
import { asIconName } from '@/components/ui/icons/asIconName';
import { useSavedSecretCatalog } from '@/components/secrets/useSavedSecretCatalog';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { getSherpaSttPackOptions, readNativeSherpaSttPackRefusal } from '@/voice/sherpa/stt/sherpaStreamingSttPacks';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { VoiceMarkArt } from '@/components/voice/presence/VoiceMark';
import { formatHappierVoiceDuration, useHappierVoiceMinutes, useHappierVoicePlanName } from '@/voice/minutes/happierVoiceMinutes';
import { VoiceProcessingLine } from '@/voice/settings/panels/VoiceProcessingLine';
import { showHappierVoiceMinutesSheet } from '@/voice/minutes/showHappierVoiceMinutesSheet';

const voiceProviderRegistry = createDefaultVoiceProviderRegistry();
const selectPlanIncludesVoice = (entry: AccountPlanEntry) => (entry.data?.limits.voiceMinutesPerMonth ?? 0) > 0;

type DictationReadinessCheck = Readonly<{
  providerId: string;
  nativeModelPackId: string | null;
  nativeRecognitionLanguage: string | null;
  status: 'checking' | 'checked';
  nativeLocalNeuralModel: VoiceReadinessFact | null;
  nativeModelInstalled?: boolean | null;
  rawCredentialAuthorization: 'ready' | 'approval_required' | 'unknown' | null;
  rawAuthorizationKey: string;
}>;

function resolveRuntimePlatform(): VoiceRuntimePlatform | 'unknown' {
  const parsed = VoiceRuntimePlatformSchema.safeParse(Platform.OS);
  return parsed.success ? parsed.data : 'unknown';
}

/** The automatic language's menu id; language codes never collide with it. */
const AUTOMATIC_LANGUAGE_ID = 'automatic';

/**
 * Shares selected Dictation facts with the hub. The passive check is the returned operation: the
 * Dictation page runs it when it opens and when the checked setup changes; the hub never does.
 */

export function useVoiceDictationReadinessModel(props: Readonly<{
  voice: VoiceSettings;
  setVoice: (next: VoiceSettings) => void;
  popoverBoundaryRef?: React.RefObject<any> | null;
  executionMachineId: string | null;
  executionMachineSelectionKind?: VoiceExecutionMachineSelection['kind'];
  localAvailability: VoiceProviderLocalAvailability;
  daemonRouteDiagnosticReason?: VoiceDaemonRouteDiagnosticReason | null;
  onRecoveryAction?: (action: VoiceRoleReadiness['recoveryAction']) => void;
}>) {
  const { theme } = useUnistyles();
  const providerSpecs = useLocalSttProviderSpecs('dictation_stt');
  const voiceSettingsV1 = useSetting('voiceSettingsV1');
  const secrets = useSetting('secrets');
  const accountSettings = React.useMemo(() => ({ voiceSettingsV1, secrets }), [voiceSettingsV1, secrets]);
  const settingsScope = useAccountSettingsScope();
  const purposes = useConnectedAccountCatalog('purposes', settingsScope);
  const connectedPurposes = purposes.status === 'ready' && !purposes.stale ? purposes.value : null;
  const savedSecretCatalog = useSavedSecretCatalog();
  const dictation = props.voice.dictation ?? voiceDictationSettingsDefaults;
  const [openMenu, setOpenMenu] = React.useState<null | 'language'>(null);
  const [readinessCheck, setReadinessCheck] = React.useState<DictationReadinessCheck | null>(null);
  const nativeModelCheckInFlight = React.useRef(false);
  // The engine list's host: a recovery that asks to switch engine returns focus there (on web, to the chosen radio).
  const providerControlRef = React.useRef<View | null>(null);
  const platform = resolveRuntimePlatform();
  const readinessSettings = { ...accountSettings, voice: props.voice };
  const nativeModelSelection = resolveVoiceDictationNativeLocalNeuralModelSelection({
    registry: voiceProviderRegistry,
    settings: readinessSettings,
    platform,
  });
  const selectedRawSpeechTargets = projectVoiceRawSpeechReadinessTargets(readinessSettings, voiceProviderRegistry, props.executionMachineId, 'dictation', connectedPurposes);
  const selectedRawSpeechTarget = selectedRawSpeechTargets?.[0] ?? null;
  const selectedRawSpeechContribution = selectedRawSpeechTarget?.contribution ?? null;
  const rawAuthorizationKey = JSON.stringify({
    target: selectedRawSpeechTarget,
    machineId: props.executionMachineId,
    realm: 'daemon',
    phase: 'speech',
    settingsScope,
    credentialBindings: voiceSettingsV1.credentialBindings,
    legacySecrets: secrets.map(({ id, kind, updatedAt }) => ({ id, kind, updatedAt })),
    purposes,
    savedSecretCatalog: {
      status: savedSecretCatalog.status,
      stale: savedSecretCatalog.stale,
      entries: savedSecretCatalog.sharedEntries.map((entry) => ({
        ref: entry.ref,
        revision: entry.revision,
        materialStatus: entry.materialStatus,
      })),
    },
  });
  const observesInlineModel = dictation.sttBinding === 'explicit' && nativeModelSelection.packId !== null;
  const onNativeModelInstalledChange = useEventCallback((packId: string, installed: boolean | null) => {
    if (!observesInlineModel || packId !== nativeModelSelection.packId) return;
    setReadinessCheck({
      providerId: nativeModelSelection.providerId,
      nativeModelPackId: packId,
      nativeRecognitionLanguage: nativeModelSelection.language,
      status: 'checked',
      nativeLocalNeuralModel: null,
      nativeModelInstalled: installed,
      rawCredentialAuthorization: null,
      rawAuthorizationKey,
    });
  });
  const isCurrentReadinessCheck = readinessCheck !== null
    && readinessCheck.providerId === nativeModelSelection.providerId
    && readinessCheck.nativeModelPackId === nativeModelSelection.packId
    && (readinessCheck.nativeModelInstalled !== undefined
      || (readinessCheck.nativeRecognitionLanguage === nativeModelSelection.language
        && readinessCheck.rawAuthorizationKey === rawAuthorizationKey));
  const isCheckingReadiness = readinessCheck?.status === 'checking';
  const inlineModelReadiness: VoiceReadinessFact | undefined =
    readinessCheck?.nativeModelInstalled === undefined || !nativeModelSelection.packId ? undefined
      : readNativeSherpaSttPackRefusal(nativeModelSelection.packId, nativeModelSelection.language) ? 'incompatible'
      : readinessCheck.nativeModelInstalled === null ? 'unknown'
      : readinessCheck.nativeModelInstalled ? 'ready' : 'missing';
  const checkedReadiness = isCurrentReadinessCheck && readinessCheck?.status === 'checked'
    ? resolveVoiceDictationReadiness({
        connectedPurposes,
        registry: voiceProviderRegistry,
        settings: readinessSettings,
        platform,
        executionMachineId: props.executionMachineId,
        executionMachineSelectionKind: props.executionMachineSelectionKind,
        localAvailability: props.localAvailability,
        nativeLocalNeuralModel: inlineModelReadiness ?? readinessCheck.nativeLocalNeuralModel ?? undefined,
        resolveSavedSecret: savedSecretCatalog.resolveReference,
        ...(selectedRawSpeechContribution && readinessCheck.rawCredentialAuthorization
          ? {
              rawCredentialAuthorization: {
                contribution: selectedRawSpeechContribution,
                machineId: props.executionMachineId,
                realm: 'daemon',
                phase: 'speech',
                status: readinessCheck.rawCredentialAuthorization,
              },
            }
          : {}),
      })
    : null;
  const recoveryAction = checkedReadiness?.recoveryAction ?? 'none';
  const recoveryActionHandler = recoveryAction === 'none'
    ? null
    : props.onRecoveryAction ?? null;
  const selectedId = dictation.sttBinding === 'same_as_local' || dictation.sttBinding === 'hosted'
    ? dictation.sttBinding
    : dictation.stt.provider;
  // Which speech Dictation actually uses (the binding, or what "Same as voice conversations" follows): one owner.
  const hostedStt = resolveVoiceDictationSttSource(props.voice, voiceProviderRegistry) === 'hosted';
  const localAdapter = resolveLocalVoiceAdapterSettings({ voice: props.voice });
  const selectedStt = dictation.sttBinding === 'explicit'
    ? dictation.stt
    : localAdapter.config.stt;
  const providerSpec = hostedStt ? undefined : providerSpecs.find(spec => spec.id === selectedStt.provider);
  /** The speech step every Dictation pipeline names (the page's card and the Voice hub). */
  const pipelineStt = hostedStt
    ? { providerId: 'hosted', title: t('settingsVoice.pages.dictation.hostedTitle'), localNeuralExecution: null }
    : { providerId: selectedStt.provider, title: providerSpec?.title ?? selectedStt.provider,
        localNeuralExecution: selectedStt.localNeural?.execution ?? null };
  const setDictation = (next: typeof dictation): void => {
    setReadinessCheck((current) => current?.status === 'checking' || current?.nativeModelInstalled !== undefined ? current : null);
    props.setVoice({ ...props.voice, dictation: next });
  };
  const checkSetup = React.useCallback(() => {
    if (nativeModelCheckInFlight.current || isCheckingReadiness) return;
    const { providerId, packId, language } = nativeModelSelection;
    if (!packId && !selectedRawSpeechContribution) {
      setReadinessCheck({
        providerId,
        nativeModelPackId: null,
        nativeRecognitionLanguage: language,
        status: 'checked',
        nativeLocalNeuralModel: null,
        rawCredentialAuthorization: selectedRawSpeechTargets === null ? 'unknown' : null,
        rawAuthorizationKey,
      });
      return;
    }

    // This ref only closes the native event-batching gap before the existing
    // checking state has rendered. It stores no request identity or history.
    nativeModelCheckInFlight.current = true;
    setReadinessCheck({
      providerId,
      nativeModelPackId: packId,
      nativeRecognitionLanguage: language,
      status: 'checking',
      nativeLocalNeuralModel: null,
      rawCredentialAuthorization: null,
      rawAuthorizationKey,
    });
    void inspectVoiceDictationSettingsReadiness({ packId, language, rawTarget: selectedRawSpeechTarget }).then(({ nativeLocalNeuralModel, rawCredentialAuthorization }) => {
      nativeModelCheckInFlight.current = false;
      setReadinessCheck((current) => (
        current?.status === 'checking'
        && current.providerId === providerId
        && current.nativeModelPackId === packId
        && current.nativeRecognitionLanguage === language
          ? {
              ...current,
              status: 'checked',
              nativeLocalNeuralModel,
              rawCredentialAuthorization,
            }
          : current
      ));
    });
  }, [isCheckingReadiness, nativeModelSelection, rawAuthorizationKey, selectedRawSpeechTarget, selectedRawSpeechTargets]);
  const handleRecoveryAction = React.useCallback(() => {
    if (!recoveryActionHandler) return;
    if (recoveryAction === 'switch_provider') {
      restoreFocusToBestTarget(providerControlRef);
    }
    recoveryActionHandler(recoveryAction);
  }, [recoveryAction, recoveryActionHandler]);

  // What "Same as voice conversations" follows, in one line: the engine and, for a speech model, its pack (lab v12).
  const followedStt = localAdapter.config.stt;
  const followsHosted = resolveVoiceDictationSttSource({
    ...props.voice, dictation: { ...props.voice.dictation, sttBinding: 'same_as_local' },
  }, voiceProviderRegistry) === 'hosted';
  const followedEngineTitle = getLocalSttProviderSpec(followedStt.provider)?.title ?? followedStt.provider;
  const followedPackTitle = followedStt.provider === 'local_neural'
    ? getSherpaSttPackOptions({ streamingOnly: false }).find((pack) => pack.id === followedStt.localNeural?.assetId)?.title ?? null
    : null;
  const engineOptions: ReadonlyArray<Readonly<{ id: string; title: string; subtitle?: string; iconName: IconName }>> = [
    {
      id: 'same_as_local',
      title: t('settingsVoice.pages.dictation.sameAsConversations'),
      subtitle: t('settingsVoice.pages.dictation.sameAsConversationsUses', {
        engine: followsHosted ? t('settingsVoice.pages.dictation.hostedTitle')
          : followedPackTitle ? `${followedEngineTitle} · ${followedPackTitle}` : followedEngineTitle,
      }),
      iconName: 'link',
    },
    // Happier Voice as a speech-to-text engine (lab v12): second, after what Voice conversations uses.
    {
      id: 'hosted',
      title: t('settingsVoice.pages.dictation.hostedTitle'),
      subtitle: t('settingsVoice.pages.minutes.managed'),
      iconName: 'microphone',
    },
    ...providerSpecs.map((spec) => ({
      id: spec.id,
      title: spec.title,
      subtitle: spec.subtitle,
      iconName: asIconName(spec.iconName) ?? 'microphone',
    })),
  ];
  const projectReadiness = (settings: typeof readinessSettings) => resolveVoiceDictationReadiness({
    connectedPurposes,
    registry: voiceProviderRegistry, settings, platform,
    executionMachineId: props.executionMachineId,
    executionMachineSelectionKind: props.executionMachineSelectionKind,
    localAvailability: props.localAvailability,
    resolveSavedSecret: savedSecretCatalog.resolveReference,
  });
  const readiness = checkedReadiness ?? projectReadiness(readinessSettings);
  /** What choosing this engine would need, from the same readiness owner as the card. Only the page asks. */
  const readinessForEngine = (id: string): VoiceRoleReadiness | null => {
    if (id === selectedId) return readiness;
    const voice = applyVoiceDictationEngineChoice(props.voice, voiceProviderRegistry, id,
      resolveLocalNeuralExecutionPolicy({ requestedExecution: props.voice.dictation.stt.localNeural.execution, platformOs: platform }).preferredExecution);
    return voice ? projectReadiness({ ...accountSettings, voice }) : null;
  };
  const engineChoices = engineOptions.map((option) => {
    const engineReadiness = readinessForEngine(option.id);
    return {
      ...option,
      readiness: engineReadiness,
      // Setup still needs selection to expose model/credential controls. A
      // disabled speech service cannot use those controls until policy changes.
      selectable: engineReadiness !== null && engineReadiness.code !== 'server_feature_disabled',
    };
  // Happier Voice is offered only where this server runs it; a chosen one stays visible to say so.
  }).filter((option) => option.id !== 'hosted' || option.selectable || option.id === selectedId);
  const selectEngine = (id: string) => {
    if (id === selectedId || !engineChoices.find((option) => option.id === id)?.selectable) return;
    const voice = applyVoiceDictationEngineChoice(props.voice, voiceProviderRegistry, id,
      resolveLocalNeuralExecutionPolicy({ requestedExecution: props.voice.dictation.stt.localNeural.execution, platformOs: platform }).preferredExecution);
    if (!voice) return;
    setReadinessCheck((current) => current?.status === 'checking' ? current : null);
    props.setVoice(voice);
  };

  return {
    engineOptions: engineChoices, selectedId, theme, providerControlRef, selectEngine, providerSpec, providerSpecs, selectedStt, pipelineStt,
    dictation, setDictation, setReadinessCheck, localAdapter, openMenu, setOpenMenu,
    isCheckingReadiness, checkSetup, checkedReadiness, recoveryActionHandler, handleRecoveryAction,
    retryReadinessCheck: (fact: VoiceSettingsRetryFact) => {
      if (!nativeModelSelection.packId || fact.code !== 'model_unknown') return false;
      checkSetup();
      return true;
    },
    readinessCheckKey: JSON.stringify([nativeModelSelection.providerId, nativeModelSelection.packId, nativeModelSelection.language, rawAuthorizationKey]),
    isCurrentReadinessCheck, observesInlineModel, onNativeModelInstalledChange,
    readiness,
  };
}

export function DictationSettingsSection(props: Parameters<typeof useVoiceDictationReadinessModel>[0]) {
  useVoiceProviderDeclarationDemand();
  const searchPrerequisite = useVoiceSettingsSearchPrerequisite();
  const declarations = useVoiceContributedSettingsDeclarations('voiceDictation');
  const {
    engineOptions, selectedId, theme, providerControlRef, selectEngine, providerSpec, providerSpecs, selectedStt, pipelineStt,
    dictation, setDictation, openMenu, setOpenMenu,
    isCheckingReadiness, checkSetup, recoveryActionHandler, handleRecoveryAction, readiness, retryReadinessCheck,
    readinessCheckKey, isCurrentReadinessCheck, observesInlineModel, onNativeModelInstalledChange,
  } = useVoiceDictationReadinessModel(props);
  // Always-on card readiness (lab D): the model's passive check runs when this page opens and whenever
  // the engine, model pack or credential it checks changes. The hub reads the same model and never
  // renders this section, so it never probes. Passive only: no microphone, no audio.
  const checkSetupRef = React.useRef(checkSetup);
  checkSetupRef.current = checkSetup;
  React.useEffect(() => {
    if (!observesInlineModel && !isCurrentReadinessCheck && !isCheckingReadiness) checkSetupRef.current();
  }, [readinessCheckKey, isCurrentReadinessCheck, isCheckingReadiness, observesInlineModel]);
  const executionMachine = useVoiceExecutionMachinePresentation();
  const dictationPipeline = React.useMemo(() => buildVoiceDictationPipeline({
    sttProviderId: pipelineStt.providerId,
    sttTitle: pipelineStt.title,
    localNeuralExecution: pipelineStt.localNeuralExecution,
    readiness,
    machine: { machineId: executionMachine.selectedMachineId, machineLabel: executionMachine.machineLabel, reachableMachineId: executionMachine.machineId },
  }), [executionMachine.machineId, executionMachine.machineLabel, executionMachine.selectedMachineId, pipelineStt.localNeuralExecution, pipelineStt.providerId, pipelineStt.title, readiness]);
  // Read minutes while this page is presented. A confirmed zero can offer more minutes on the chosen row.
  const hostedOffered = engineOptions.some((option) => option.id === 'hosted');
  const hostedPresented = useLayoutPresentationActive() && hostedOffered;
  const minutes = useHappierVoiceMinutes(hostedPresented);
  const usesPlanName = minutes !== null && minutes.sessionLimitSeconds === undefined
    && (minutes.remainingSeconds === 0 || (minutes.month?.remainingSeconds ?? 0) > 0);
  const planName = useHappierVoicePlanName(hostedPresented && usesPlanName);
  const planIncludesVoice = useAccountPlanValue(selectPlanIncludesVoice);
  const hostedHasMinutes = minutes === null ? null : minutes.sessionLimitSeconds !== undefined || minutes.remainingSeconds > 0;
  let hostedSubtitle = t('settingsVoice.pages.minutes.managed');
  if (minutes?.sessionLimitSeconds !== undefined) {
    hostedSubtitle = t('settingsVoice.pages.minutes.perConversation', { duration: formatHappierVoiceDuration(minutes.sessionLimitSeconds) });
  } else if (minutes && minutes.remainingSeconds > 0) {
    hostedSubtitle = planName && planIncludesVoice && (minutes.month?.remainingSeconds ?? 0) > 0
      ? t('settingsVoice.pages.minutes.includedWith', { plan: planName })
      : t('settingsVoice.pages.minutes.minLeft', { duration: formatHappierVoiceDuration(minutes.remainingSeconds) });
  } else if (minutes && planName !== null) {
    hostedSubtitle = t('settingsVoice.pages.minutes.noMinutesManaged', { plan: planName });
  }

  const router = useRouter();
  const cleanupOn = useSetting('voiceCleanupRunnerV1') != null;
  // The chosen engine's own options open inside its row (lab v12); "Same as voice conversations" has none of its
  // own: its controls live on Voice conversations, so it stays one summary line.
  const renderSelectedEngineSettings = () => {
    // Dictation draws the language itself, below: an engine with only that opens nothing in its row.
    if (dictation.sttBinding !== 'explicit' || !providerSpec?.Settings || providerSpec.settingsOnlyLanguage) return null;
    const Settings = providerSpec.Settings;
    return (
      <FieldCardRowsContext.Provider value>
      <View style={{ gap: theme.space.s16, minWidth: 0 }}>
      <Settings
        hideLanguage
        onInstalledChange={observesInlineModel ? onNativeModelInstalledChange : undefined}
        cfgStt={selectedStt}
        setStt={(stt) => setDictation({ ...dictation, stt })}
        voice={props.voice}
        setVoice={props.setVoice}
        popoverBoundaryRef={props.popoverBoundaryRef}
        daemonRouteDiagnosticReason={props.daemonRouteDiagnosticReason}
      />
      </View>
      </FieldCardRowsContext.Provider>
    );
  };

  // The chosen engine's readiness, with the one action that fixes each open fact, opens first in its row (lab v12):
  // the row names the engine, so no card above the list repeats it. A ready engine's row stays collapsed.
  const readinessOpen = React.useMemo(() => {
    const presentation = presentVoicePipeline(dictationPipeline, translateVoiceReadiness);
    return presentation.card !== null || presentation.steps.some((step) => step.readiness !== null);
  }, [dictationPipeline]);
  const pluginTheme = usePluginUiTheme(theme);
  const choices = engineOptions.map((option) => {
    const selected = option.id === selectedId;
    const hosted = option.id === 'hosted';
    const hostedOut = hosted && hostedHasMinutes === false;
    const addMinutes = hostedOut && selected && minutes?.canPurchaseTopUp ? (
      <View style={{ alignItems: 'flex-start' }}>
        <RoundButton
          testID="settings.voice.dictation.engine.hosted.add-minutes"
          size="small"
          display="secondary"
          title={t('settingsVoice.pages.minutes.addMinutes')}
          onPress={() => showHappierVoiceMinutesSheet()}
        />
      </View>
    ) : null;
    const settings = selected ? renderSelectedEngineSettings() : null;
    const open = selected && (readinessOpen || addMinutes !== null || settings !== null);
    return {
      id: option.id,
      title: option.title,
      description: hosted ? hostedSubtitle : option.subtitle,
      leading: hosted ? <VoiceMarkArt pose="ready" size={16} still /> : <Icon name={option.iconName} size={16} color={theme.colors.text.secondary} />,
      // Each engine's state in one quiet word at the row's end (lab v12), chosen or not; what it needs and the fix
      // open in the chosen row. The end slot leaves a long title its full width.
      trailing: hostedOut ? t('settingsVoice.pages.minutes.noMinutesMeta') : resolveVoiceReadinessWord(resolveVoiceReadinessTone(option.readiness)) ?? undefined,
      trailingTone: 'quiet' as const,
      disabled: !option.selectable,
      testID: `settings.voice.dictation.engine.${encodeURIComponent(option.id)}`,
      detail: open ? (
        <>
          {readinessOpen ? (
            <VoicePipelineView
              presentation="readiness"
              testID="settings.voice.dictation.pipeline"
              title={t('settingsVoice.intents.dictation.title')}
              purpose={t('settingsVoice.pages.dictation.pipelinePurpose')}
              pipeline={dictationPipeline}
              retryCheck={retryReadinessCheck}
              // The model's handler also returns focus to the engine list.
              onRecoveryAction={recoveryActionHandler ? () => handleRecoveryAction() : undefined}
            />
          ) : null}
          {addMinutes}
          {settings}
        </>
      ) : undefined,
    };
  });

  return (
    <View testID="settings.voice.section.dictation">
      <SettingAnchor setting={VOICE_DICTATION_SETTINGS.settings.readiness}>
      <SettingAnchor setting={VOICE_DICTATION_SETTINGS.settings.provider}>
      <ItemGroup
        title={t('settingsVoice.pages.dictation.engineTitle')}
        description={t('settingsVoice.pages.dictation.engineDescription')}
        surface="none"
      >
        <View ref={providerControlRef} testID="settings.voice.dictation.engines">
          <CorePluginUiPresentationScope>
            <HappierRadioChoiceList<string>
              presentation="rows"
              accessibilityLabel={t('settingsVoice.pages.dictation.engineTitle')}
              value={selectedId}
              onChange={selectEngine}
              theme={pluginTheme}
              options={choices}
            />
          </CorePluginUiPresentationScope>
        </View>
        {pipelineStt.providerId === 'hosted' ? (
          <VoiceProcessingLine
            detail={t('settingsVoice.pages.privacy.hostedDictationProcessingNotice')}
            testID="settings.voice.dictation.processing"
          />
        ) : null}
        {providerSpecs.filter((spec) => spec.id !== providerSpec?.id).map((spec) => (
          searchPrerequisite({ settings: [...getVoiceContributedSettingRefs(declarations, spec.id),
              ...(spec.id === 'local_neural' ? getVoiceLocalNeuralSttSettingRefs(VOICE_DICTATION_SETTINGS.settings) : [])], reason: t('settingsVoice.pages.search.select', { choice: spec.title, control: t('settingsVoice.dictation.provider') }) })
        ))}
      </ItemGroup>
      </SettingAnchor>
      </SettingAnchor>

      {pipelineStt.providerId !== 'hosted' ? <ItemGroup title={t('settingsVoice.pages.dictation.languageTitle')}>
        <SettingAnchor setting={VOICE_DICTATION_SETTINGS.settings.language}>
          <DropdownMenu
            open={openMenu === 'language'}
            onOpenChange={(next) => setOpenMenu(next ? 'language' : null)}
            variant="selectable"
            search={true}
            searchPlaceholder={t('settingsVoice.preferredLanguage')}
            // An empty id reads as "nothing chosen"; automatic is a real choice with its own id,
            // and an unset language (null or empty) is automatic.
            selectedId={dictation.language || AUTOMATIC_LANGUAGE_ID}
            showCategoryTitles={false}
            matchTriggerWidth={true}
            connectToTrigger={true}
            rowKind="item"
            popoverBoundaryRef={props.popoverBoundaryRef}
            itemTrigger={{
              title: t('settingsVoice.pages.dictation.dictateInTitle'),
              subtitle: t('settingsVoice.pages.dictation.dictateInDescription'),
              showSelectedSubtitle: false,
              itemProps: { subtitleLines: 0 },
            }}
            items={[
              {
                id: AUTOMATIC_LANGUAGE_ID,
                title: t('settingsVoice.pages.conversations.iSpeakAutomatic'),
                subtitle: t('settingsVoice.language.autoDetectSubtitle'),
                icon: (
                  <Icon name="sparkle" size={20} color={theme.colors.text.secondary} />
                ),
              },
              // A stored tag outside the list (a base tag like "en", written by another surface or an
              // Action) is still the choice: it reads by its name, never as "Choose…".
              ...(dictation.language && !LANGUAGES.some((language) => language.code === dictation.language)
                ? [{
                    id: dictation.language,
                    title: getLanguageDisplayNameForCode(dictation.language, getPreferredLanguage()),
                    subtitle: dictation.language,
                    icon: (
                      <Icon name="translate" size={20} color={theme.colors.text.secondary} />
                    ),
                  }]
                : []),
              ...LANGUAGES.flatMap((language) => typeof language.code === 'string' && language.code
                ? [{
                    id: language.code,
                    title: language.name,
                    subtitle: language.code,
                    icon: (
                      <Icon name="translate" size={20} color={theme.colors.text.secondary} />
                    ),
                  }]
                : []),
            ]}
            onSelect={(id) => {
              setDictation({ ...dictation, language: id === AUTOMATIC_LANGUAGE_ID ? null : id });
              setOpenMenu(null);
            }}
          />
        </SettingAnchor>
      </ItemGroup> : null}

      <ItemGroup title={t('settingsVoice.pages.dictation.relatedTitle')}>
        <Item
          testID="settings.voice.dictation.cleanup"
          icon={<Icon name="sparkle" size={16} color={theme.colors.text.secondary} />}
          title={t('settingsVoice.pages.dictation.cleanupTitle')}
          subtitle={t('settingsVoice.pages.dictation.cleanupDescription')}
          detail={cleanupOn ? t('common.on') : t('common.off')}
          accessibilityRole="button"
          onPress={() => router.push(SETTINGS_ROUTES.backgroundTasks as never)}
        />
      </ItemGroup>
    </View>
  );
}

