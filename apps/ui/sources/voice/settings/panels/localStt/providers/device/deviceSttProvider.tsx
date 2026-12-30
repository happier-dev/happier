import * as React from 'react';

import { parseLocalVoiceSttSettings } from '@/voice/local/localVoiceSettings';
import { t } from '@/text';

import type { LocalSttProviderSettingsProps, LocalSttProviderSpec } from '../_types';
import { LocalNeuralSttLanguageItem } from '../localNeural/LocalNeuralSttLanguageItem';

function DeviceSttSettings(props: LocalSttProviderSettingsProps) {
  const [open, setOpen] = React.useState(false);
  if (props.hideLanguage) return null;
  const stt = parseLocalVoiceSttSettings(props.cfgStt);
  return <LocalNeuralSttLanguageItem
    language={stt.localNeural.language}
    open={open}
    onOpenChange={setOpen}
    popoverBoundaryRef={props.popoverBoundaryRef}
    onSelect={language => props.setStt({ ...stt, localNeural: { ...stt.localNeural, language } })}
  />;
}

export const deviceSttProviderSpec: LocalSttProviderSpec = {
  id: 'device',
  get title() { return t('settingsVoice.local.deviceStt'); },
  get subtitle() { return t('settingsVoice.local.deviceSttSubtitle'); },
  iconName: 'microphone',
  Settings: DeviceSttSettings,
  settingsOnlyLanguage: true,
  get detail() { return t('settingsVoice.local.deviceSttDetail'); },
};
