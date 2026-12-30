import * as React from 'react';
import { Platform } from 'react-native';

import { useHappierVoiceReadiness } from '@/hooks/server/useHappierVoiceSupport';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { useVoiceExecutionMachinePresentation, useVoiceExecutionMachineSelection } from '@/voice/credentials/useExecutionMachinePresentation';
import { projectVoiceDictationRuntimeSettings } from '@/voice/dictation/voiceDictationRuntimeSettings';
import { resolveLocalVoiceDaemonSpeechModels } from '@/voice/local/localVoiceSettings';
import { useDaemonVoiceModelCatalogState } from '@/voice/settings/panels/modelCatalog/useDaemonVoiceModelCatalogState';
import {
  resolveVoiceDaemonModelAvailabilityFromCatalogState,
  resolveVoiceDaemonModelKindAvailabilityFromCatalogState,
  resolveVoiceDaemonRouteDiagnosticReason,
  resolveVoiceProviderLocalAvailability,
  useVoiceProviderLocalAvailabilityInputs,
} from '@/voice/settings/voiceProviderLocalAvailability';

import { resolveNativeConversationModels, type NativeConversationModels } from './nativeConversationModelReadiness';

type VoiceReadinessPurpose = 'conversation' | 'dictation';

/** Use the same selected speech roles as admission for the surface's purpose. */
function useSelectedSpeechModels(voice: VoiceSettings, purpose: VoiceReadinessPurpose) {
  return React.useMemo(() => {
    const dictation = purpose === 'dictation' ? projectVoiceDictationRuntimeSettings({ voice }) : null;
    const daemonModels = resolveLocalVoiceDaemonSpeechModels(dictation?.settings.voice ?? voice, {
      recognition: dictation?.source !== 'hosted',
      synthesis: purpose === 'conversation',
      capturePurpose: purpose,
    });
    const nativeModels = purpose === 'conversation' ? resolveNativeConversationModels(voice, Platform.OS) : null;
    return { ...daemonModels, nativeModels };
  }, [purpose, voice]);
}

function useReadinessObservation(machineId: string | null, probeCatalog: boolean, nativeModels: NativeConversationModels | null) {
  const { supported: happierVoiceSupported, unavailableCause: hostedVoiceUnavailableCause } = useHappierVoiceReadiness();
  const daemonModelCatalog = useDaemonVoiceModelCatalogState({ enabled: probeCatalog, refreshKey: machineId });
  const observed = useVoiceProviderLocalAvailabilityInputs(machineId, nativeModels);
  return { happierVoiceSupported, hostedVoiceUnavailableCause, daemonModelCatalog, observed };
}

function useReadinessProjection(
  observation: ReturnType<typeof useReadinessObservation>,
  models: ReturnType<typeof useSelectedSpeechModels>,
) {
  const { happierVoiceSupported, hostedVoiceUnavailableCause, daemonModelCatalog, observed } = observation;
  const { loading, errorCode, statuses } = daemonModelCatalog.state;
  const localAvailability = React.useMemo(() => {
    const { selectedSttPackId, selectedTtsPackId, sttLanguageUnavailable } = models;
    const catalog = { loading, errorCode, statuses };
    const { modelState, runtimeState } = resolveVoiceDaemonModelAvailabilityFromCatalogState({ ...catalog, ...models });
    return resolveVoiceProviderLocalAvailability({
      ...observed,
      daemonModelState: modelState,
      daemonRuntimeState: runtimeState,
      daemonSpeech: {
        stt: resolveVoiceDaemonModelKindAvailabilityFromCatalogState({
          ...catalog, kind: 'stt_sherpa', selectedPackId: selectedSttPackId, languageUnavailable: sttLanguageUnavailable,
        }),
        tts: resolveVoiceDaemonModelKindAvailabilityFromCatalogState({ ...catalog, kind: 'tts_sherpa', selectedPackId: selectedTtsPackId }),
      },
    });
  }, [observed, loading, errorCode, statuses, models]);
  return {
    happierVoiceSupported,
    hostedVoiceUnavailableCause,
    daemonModelCatalog,
    localAvailability,
    daemonRouteDiagnosticReason: resolveVoiceDaemonRouteDiagnosticReason(localAvailability),
    requiresDaemonModels: models.requireStt || models.requireTts,
  };
}

/**
 * Passive surfaces observe the existing catalog facts. The open setup panel and Conversations
 * can request a catalog read when their selected speech roles use daemon models.
 */
export function useVoiceSettingsReadinessInputs(voice: VoiceSettings, options: Readonly<{
  probeMachine: boolean;
  purpose: VoiceReadinessPurpose;
}>) {
  const executionMachine = useVoiceExecutionMachineSelection();
  const models = useSelectedSpeechModels(voice, options.purpose);
  const observed = useReadinessObservation(executionMachine.machineId, options.probeMachine && (models.requireStt || models.requireTts),
    options.probeMachine ? models.nativeModels : null);
  return { executionMachine, ...useReadinessProjection(observed, models) };
}

export function useVoiceHubReadinessInputs(voice: VoiceSettings, panelOpen: boolean) {
  const executionMachine = useVoiceExecutionMachinePresentation();
  const conversationModels = useSelectedSpeechModels(voice, 'conversation');
  const dictationModels = useSelectedSpeechModels(voice, 'dictation');
  const observed = useReadinessObservation(executionMachine.machineId,
    panelOpen && (conversationModels.requireStt || conversationModels.requireTts), panelOpen ? conversationModels.nativeModels : null);
  const conversation = useReadinessProjection(observed, conversationModels);
  const dictation = useReadinessProjection(observed, dictationModels);
  return { executionMachine, conversation: { ...conversation, executionMachine }, dictation };
}
