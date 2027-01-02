import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';

import { SettingRow } from '@/components/settings/shell/SettingRow';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { Modal } from '@/modal';
import { useLocalSettingMutable } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { resolveNativeVoiceShortcutUrl } from '@/voice/session/nativeVoiceShortcut';
import { VOICE_ADVANCED_SETTINGS } from '@/voice/settings/voiceSettingsDeclarations';

export function VoiceShortcutSettings() {
    const [enabled, setEnabled] = useLocalSettingMutable('voiceShortcutEnabled');
    const copy = useClipboardWrite(undefined, { enabled });
    const copyFeedback = useHappierCopyFeedback();
    const setting = VOICE_ADVANCED_SETTINGS.settings.shortcutEnabled;
    return (
        <>
            <SettingRow
                setting={setting}
                subtitleLines={0}
                showChevron={false}
                rightElement={<Switch
                    accessibilityLabel={t(setting.titleKey)}
                    testID="settings.voice.shortcut.enabled"
                    value={enabled}
                    onValueChange={setEnabled}
                />}
            />
            {enabled ? <Item
                testID="settings.voice.shortcut.copy"
                title={t('voicePresence.shortcut.copyLink')}
                subtitle={t('voicePresence.shortcut.copyDescription')}
                subtitleLines={0}
                showChevron={false}
                detail={copyFeedback.isCopied('shortcutLink') ? t('common.copied') : undefined}
                onPress={async () => {
                    if (await copy(resolveNativeVoiceShortcutUrl())) copyFeedback.markCopied('shortcutLink');
                    else Modal.alert(t('common.error'), t('items.failedToCopyToClipboard'));
                }}
            /> : null}
        </>
    );
}
