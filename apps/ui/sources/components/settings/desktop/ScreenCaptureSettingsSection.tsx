import { router } from 'expo-router';
import * as React from 'react';

import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { showKeyboardShortcutCapturePrompt } from '@/components/settings/keyboard/showKeyboardShortcutCapturePrompt';
import {
    configureNativeCaptureShortcuts,
    openNativeCapturePermissionSettings,
    pickCaptureLibraryFolder,
    readCaptureLibraryFolder,
    relaunchForCapturePermission,
    showCaptureLibraryFolder,
    type NativeCaptureBindingKey,
    type NativeCaptureShortcutSnapshot,
} from '@/desktop/capture/nativeCapture';
import { formatKeybindingLabel, parseKeybindingRule } from '@/keyboard/bindings';
import { resolveKeyboardPlatform } from '@/keyboard/runtime';
import { useLocalSetting, useSetting } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useHoldToTalkUnavailable } from '@/voice/settings/useHoldToTalkUnavailable';

import { recordDesktopCaptureShortcut } from './desktopCapturePreferenceBinding';
import { DESKTOP_SETTINGS } from './desktopSettings';
import { ScreenCaptureSettingsRows, type CaptureShortcutRow } from './ScreenCaptureSettingsRows';
import { useScreenCaptureSettings, type CaptureSettingsRead } from './useScreenCaptureSettings';

/** Native bindings spell the primary modifier CmdOrCtrl; everything the person reads says it their way. */
function formatNativeBinding(binding: string, platform: ReturnType<typeof resolveKeyboardPlatform>): string {
    return formatKeybindingLabel(parseKeybindingRule(binding.split('+').map((token) => token === 'CmdOrCtrl' ? 'Mod' : token).join('+')), platform);
}

function requiresDesktopShortcutSettings(snapshot: NativeCaptureShortcutSnapshot | null): boolean {
    return snapshot?.backend === 'portal' && snapshot.availability === 'ready' && !snapshot.configureSupported;
}

export function projectCaptureShortcutRows(
    read: CaptureSettingsRead<NativeCaptureShortcutSnapshot>,
    platform: ReturnType<typeof resolveKeyboardPlatform>,
    /** Why the chosen Voice service can't be held to talk; the native Voice shortcut is a hold. */
    holdToTalkUnavailable: string | null = null,
): Readonly<Record<NativeCaptureBindingKey, CaptureShortcutRow>> {
    const snapshot = read.status === 'ready' ? read.value : null;
    const status = read.status !== 'ready' ? read.status : snapshot?.availability === 'ready' ? 'ready'
        : snapshot?.availability === 'pending' ? 'loading' : 'failed';
    const portalSettings = requiresDesktopShortcutSettings(snapshot);
    const row = (key: NativeCaptureBindingKey): CaptureShortcutRow => {
        const binding = snapshot?.bindings.find((candidate) => candidate.key === key);
        const portal = snapshot?.backend === 'portal';
        const noInstant = portal && key === 'instantWindowShortcut';
        const voice = key === 'voiceShortcut';
        const rowStatus = voice && status === 'ready' && !binding ? 'failed' : status;
        return {
            status: rowStatus,
            label: rowStatus === 'ready' && binding?.active
                ? (portal ? binding.active : formatNativeBinding(binding.active, platform)) : null,
            note: noInstant ? t('screenCapture.settings.notOnWayland')
                : binding?.failure === 'conflict' ? t('screenCapture.settings.conflict')
                : binding?.failure ? t('screenCapture.settings.refused')
                : voice && !portalSettings && rowStatus === 'ready'
                    ? portal ? t('screenCapture.settings.voiceShortcutToggle')
                        : holdToTalkUnavailable ?? t('screenCapture.settings.voiceShortcutHold') : null,
            editable: !noInstant && !portalSettings && rowStatus === 'ready',
            ...(voice && !portal && rowStatus === 'ready' && binding?.active ? { removable: true } : {}),
        };
    };
    return { captureShortcut: row('captureShortcut'), instantWindowShortcut: row('instantWindowShortcut'),
        recordingShortcut: row('recordingShortcut'), voiceShortcut: row('voiceShortcut') };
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
    const record = async (key: NativeCaptureBindingKey) => {
        if (shortcutSnapshot?.backend === 'portal') {
            await configureNativeCaptureShortcuts();
            return;
        }
        const value = await recordDesktopCaptureShortcut(() => showKeyboardShortcutCapturePrompt({
            title: t(`screenCapture.settings.${key}`),
            platform,
        }));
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
