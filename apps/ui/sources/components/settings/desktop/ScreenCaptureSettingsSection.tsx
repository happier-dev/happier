import { router } from 'expo-router';
import * as React from 'react';

import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import {
    openNativeCapturePermissionSettings,
    pickCaptureLibraryFolder,
    readCaptureLibraryFolder,
    relaunchForCapturePermission,
    showCaptureLibraryFolder,
} from '@/desktop/capture/nativeCapture';
import { resolveKeyboardPlatform } from '@/keyboard/runtime';
import { useLocalSetting, useSetting } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useHoldToTalkUnavailable } from '@/voice/settings/useHoldToTalkUnavailable';

import { DESKTOP_SETTINGS } from './desktopSettings';
import { projectDesktopShortcut, recordDesktopShortcut, requiresDesktopShortcutSettings,
    type DesktopShortcutPlatform, type DesktopShortcutsRead } from './desktopShortcutState';
import { ScreenCaptureSettingsRows, type CaptureShortcutKey, type CaptureShortcutRow } from './ScreenCaptureSettingsRows';
import { useScreenCaptureSettings } from './useScreenCaptureSettings';

export function projectCaptureShortcutRows(
    read: DesktopShortcutsRead,
    platform: DesktopShortcutPlatform,
    /** Why the chosen Voice service can't be held to talk; the native Voice shortcut is a hold. */
    holdToTalkUnavailable: string | null = null,
): Readonly<Record<CaptureShortcutKey, CaptureShortcutRow>> {
    const project = (key: CaptureShortcutKey): CaptureShortcutRow => {
        const { row, portal, removable } = projectDesktopShortcut(read, key, platform);
        const noInstant = portal && key === 'instantWindowShortcut';
        const voice = key === 'voiceShortcut';
        return {
            ...row,
            note: noInstant ? t('screenCapture.settings.notOnWayland')
                : row.note ?? (voice && row.editable
                    ? portal ? t('screenCapture.settings.voiceShortcutToggle')
                        : holdToTalkUnavailable ?? t('screenCapture.settings.voiceShortcutHold') : null),
            editable: !noInstant && row.editable,
            ...(voice && removable ? { removable: true } : {}),
        };
    };
    return { captureShortcut: project('captureShortcut'), instantWindowShortcut: project('instantWindowShortcut'),
        recordingShortcut: project('recordingShortcut'), voiceShortcut: project('voiceShortcut') };
}

/** Mounted only in the desktop app, so its native reads start with the page and end with it. */
export const ScreenCaptureSettingsSection = React.memo(function ScreenCaptureSettingsSection() {
    const { shortcuts, permissions, folder, windowShadow } = useScreenCaptureSettings();
    const { setSetting } = useSettingActionFeedback();
    const sound = useLocalSetting('screenCaptureSound');
    const holdToTalkUnavailable = useHoldToTalkUnavailable(useSetting('voice'));
    const includeWindowText = useLocalSetting('screenCaptureIncludeWindowText');
    const [platform] = React.useState(resolveKeyboardPlatform);
    const [defaultFolder, setDefaultFolder] = React.useState<string | null>(null);
    const chosenFolder = folder.status === 'ready' ? folder.value : null;
    React.useEffect(() => {
        if (chosenFolder === null) void readCaptureLibraryFolder().then(setDefaultFolder);
    }, [chosenFolder]);

    const shortcutSnapshot = shortcuts.status === 'ready' ? shortcuts.value : null;
    const record = async (key: CaptureShortcutKey) => {
        const value = await recordDesktopShortcut(DESKTOP_SETTINGS.settings[key], shortcutSnapshot, platform);
        if (value !== null) await setSetting(DESKTOP_SETTINGS.settings[key], value);
    };
    return (
        <ScreenCaptureSettingsRows
            desktopShortcutSettings={requiresDesktopShortcutSettings(shortcutSnapshot)}
            shortcuts={projectCaptureShortcutRows(shortcuts, platform, holdToTalkUnavailable)}
            sound={sound}
            onSoundChange={(value) => void setSetting(DESKTOP_SETTINGS.settings.captureSound, value)}
            includeWindowText={includeWindowText}
            onIncludeWindowTextChange={(value) => void setSetting(DESKTOP_SETTINGS.settings.captureIncludeWindowText, value)}
            windowShadow={windowShadow.status === 'ready' ? windowShadow.value : null}
            onIncludeWindowShadowChange={(value) => void setSetting(DESKTOP_SETTINGS.settings.captureIncludeWindowShadow, value)}
            folder={chosenFolder ?? defaultFolder}
            onChooseFolder={() => void pickCaptureLibraryFolder().then((path) => {
                if (path) void setSetting(DESKTOP_SETTINGS.settings.captureFolder, path);
            })}
            onShowFolder={() => void showCaptureLibraryFolder()}
            onRecordShortcut={(key) => fireAndForget(record(key), { tag: 'ScreenCaptureSettingsSection.shortcut' })}
            onRemoveVoiceShortcut={() => void setSetting(DESKTOP_SETTINGS.settings.voiceShortcut, null)}
            permissions={permissions.status === 'ready' ? permissions.value : null}
            onOpenPermission={(subject) => void openNativeCapturePermissionSettings(subject)}
            onReopen={() => void relaunchForCapturePermission()}
            onOpenApprovals={() => router.push('/settings/actions')}
        />
    );
});
