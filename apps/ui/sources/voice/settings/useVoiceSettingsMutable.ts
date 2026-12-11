import { useSetting } from '@/sync/store/hooks';
import * as React from 'react';
import { useApplyVoiceSettingsEdit } from '@/sync/store/settingsWriters';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { presentSettingWriteFailure } from '@/components/settings/shell/writeFailure';

/**
 * `next` is an edit of `before`: the Voice settings it was made from, the rendered value unless the edit
 * waited (a confirmation) while newer settings arrived. The writer rebases `before → next` onto the latest.
 */
export function useVoiceSettingsMutable(): [VoiceSettings, (next: VoiceSettings, before?: VoiceSettings) => Promise<void>] {
  const applyEdit = useApplyVoiceSettingsEdit();
  const voice = useSetting('voice') as VoiceSettings;
  const setVoice = React.useCallback((next: VoiceSettings, before: VoiceSettings = voice) => {
    const operation = applyEdit(before, next);
    fireAndForget(operation, { tag: 'Voice settings edit', logError: false, onError: presentSettingWriteFailure });
    return operation;
  }, [applyEdit, voice]);
  return [voice, setVoice];
}
