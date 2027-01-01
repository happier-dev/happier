import * as React from 'react';
import { resolveLocalVoiceDaemonSttPackId } from '@/voice/local/localVoiceSettings';

import type { VoiceLocalSttSettings } from '@/sync/domains/settings/voiceLocalSttSettings';
import type { VoiceDaemonRouteDiagnosticReason } from '@/voice/settings/voiceProviderLocalAvailability';
import { resolveLocalNeuralExecutionPolicy } from '@/voice/runtime/daemonInference/daemonVoiceInferencePolicy';
import { DaemonVoiceInferenceExecutionChoice } from '@/voice/settings/panels/daemonInference/DaemonVoiceInferenceExecutionChoice';
import { SelectedDaemonModelPackRow } from '@/voice/settings/panels/modelCatalog/DaemonModelPackRow';
import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { useVoiceSttPurpose, useVoiceSttSettingRefs } from '@/voice/settings/useVoiceSttSettingRefs';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { supportsRecordedVoiceHandsFree } from '@/voice/runtime/input/WebVadController.web';
import { getConversationSttPackOptions, getSherpaSttPackOptions, isWholeUtteranceSttPack } from '@/voice/sherpa/stt/sherpaStreamingSttPacks';
import { t } from '@/text';
import { LocalNeuralSttLanguageItem } from './LocalNeuralSttLanguageItem';

export function LocalNeuralSttSettings(props: {
  cfg: VoiceLocalSttSettings;
  setCfg: (next: VoiceLocalSttSettings) => void;
  popoverBoundaryRef?: React.RefObject<any> | null;
  daemonRouteDiagnosticReason?: VoiceDaemonRouteDiagnosticReason | null;
  hideLanguage?: boolean;
  recognitionLanguage?: string | null;
  onInstalledChange?: (packId: string, installed: boolean | null) => void;
}) {
  const settings = useVoiceSttSettingRefs();
  const purpose = useVoiceSttPurpose();
  const [packOpen, setPackOpen] = React.useState(false);
  const [languageOpen, setLanguageOpen] = React.useState(false);
  const executionPolicy = React.useMemo(() => resolveLocalNeuralExecutionPolicy({
    requestedExecution: props.cfg.localNeural.execution,
    platformOs: 'web',
  }), [props.cfg.localNeural.execution]);
  const packOptions = purpose === 'dictation' ? getSherpaSttPackOptions({ streamingOnly: false })
    : getConversationSttPackOptions(executionPolicy.preferredExecution, undefined, supportsRecordedVoiceHandsFree());
  const daemonPackId = resolveLocalVoiceDaemonSttPackId(props.cfg.localNeural.assetId, props.recognitionLanguage ?? null);
  return (
    <>
      <SettingAnchor setting={settings.sttExecution}>
      <DaemonVoiceInferenceExecutionChoice
        execution={executionPolicy.selectableExecution}
        setExecution={(execution) => props.setCfg({
          ...props.cfg,
          provider: 'local_neural',
          localNeural: {
            ...props.cfg.localNeural,
            execution,
          },
        })}
        allowDeviceSelection={executionPolicy.allowDeviceSelection}
      />
      </SettingAnchor>
      <SettingAnchor setting={settings.sttAssetId}>
        <DropdownMenu
          open={packOpen}
          onOpenChange={setPackOpen}
          variant="selectable"
          search={false}
          selectedId={props.cfg.localNeural.assetId ?? ''}
          showCategoryTitles={false}
          rowKind="item"
          popoverBoundaryRef={props.popoverBoundaryRef}
          itemTrigger={{
            title: t('settingsVoice.local.localNeuralStt.modelPack.title'),
            showSelectedSubtitle: false,
          }}
          items={packOptions}
          onSelect={(assetId) => {
            props.setCfg({ ...props.cfg, localNeural: { ...props.cfg.localNeural, assetId,
              // Automatic is this computer here and the phone itself on a phone, which can't run this model.
              ...(purpose !== 'dictation' && isWholeUtteranceSttPack(assetId) ? { execution: 'daemon' as const } : {}) } });
            setPackOpen(false);
          }}
        />
      </SettingAnchor>
      {props.hideLanguage ? null : <LocalNeuralSttLanguageItem
        language={props.cfg.localNeural.language}
        open={languageOpen}
        onOpenChange={setLanguageOpen}
        popoverBoundaryRef={props.popoverBoundaryRef}
        onSelect={(language) => props.setCfg({
          ...props.cfg,
          provider: 'local_neural',
          localNeural: { ...props.cfg.localNeural, language },
        })}
      />}
      {executionPolicy.preferredExecution === 'daemon' && daemonPackId ? <SelectedDaemonModelPackRow
        packId={daemonPackId}
        kind="stt_sherpa"
        setting={settings.sttAssetId}
      /> : null}
    </>
  );
}
