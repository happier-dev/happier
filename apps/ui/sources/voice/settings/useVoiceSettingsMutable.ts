import { useSetting } from '@/sync/store/hooks';
import * as React from 'react';
import { useApplyVoiceSettingsEdit } from '@/sync/store/settingsWriters';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { presentSettingWriteFailure } from '@/components/settings/shell/writeFailure';

export function useVoiceSettingsMutable(): [VoiceSettings, (next: VoiceSettings) => Promise<void>] {
  const applyEdit = useApplyVoiceSettingsEdit();
  const voice = useSetting('voice') as VoiceSettings;
  const setVoice = React.useCallback((next: VoiceSettings) => {
    const operation = applyEdit(voice, next);
    fireAndForget(operation, { tag: 'Voice settings edit', logError: false, onError: presentSettingWriteFailure });
    return operation;
  }, [applyEdit, voice]);
  return [voice, setVoice];
}
