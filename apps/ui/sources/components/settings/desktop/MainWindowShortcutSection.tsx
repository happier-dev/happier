import * as React from 'react';

import { SettingRow, SettingSection } from '@/components/settings/shell/SettingRow';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { Switch } from '@/components/ui/forms/Switch';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { resolveKeyboardPlatform } from '@/keyboard/runtime';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { DESKTOP_SETTINGS } from './desktopSettings';
import { DesktopShortcutRow, type DesktopShortcutRowState } from './DesktopShortcutRow';
import { describeDesktopShortcutFailure, formatNativeBinding, readDesktopShortcutStatus, recordDesktopShortcut,
    requiresDesktopShortcutSettings, type DesktopShortcutPlatform, type DesktopShortcutsRead } from './desktopShortcutState';
import { useDesktopShortcuts } from './useDesktopShortcuts';

type MainWindowSetting = 'mainWindowShortcutEnabled' | 'mainWindowShortcut';

export type MainWindowShortcutRowsState = Readonly<{
    /** Null where the desktop turns the shortcut on and off itself (Wayland). */
    enabled: Readonly<{ value: boolean; disabled: boolean; note: string }> | null;
    shortcut: DesktopShortcutRowState;
}>;

export function projectMainWindowShortcut(
    read: DesktopShortcutsRead, platform: DesktopShortcutPlatform, unsaved: MainWindowSetting | null = null,
): MainWindowShortcutRowsState {
    const snapshot = read.status === 'ready' ? read.value : null;
    const portal = snapshot?.backend === 'portal';
    const binding = snapshot?.bindings.find(({ key }) => key === 'mainWindowShortcut');
    const availability = readDesktopShortcutStatus(read);
    // A desktop app from before this shortcut answers without it.
    const olderApp = availability === 'ready' && (!binding || snapshot?.mainWindowEnabled === undefined);
    const status = olderApp ? 'failed' : availability;
    const refusal = status === 'ready' ? describeDesktopShortcutFailure(binding) : null;
    const notSaved = (setting: MainWindowSetting) => status === 'ready' && !refusal && unsaved === setting
        ? t('settingsDesktop.mainWindow.notSaved') : null;
    const inDesktopSettings = requiresDesktopShortcutSettings(snapshot);
    const keys = status === 'ready' ? binding?.active ?? snapshot?.mainWindowShortcut ?? null : null;
    return {
        enabled: portal ? null : {
            value: status === 'ready' && snapshot?.mainWindowEnabled === true,
            disabled: status !== 'ready',
            note: notSaved('mainWindowShortcutEnabled') ?? t('settingsDesktop.mainWindow.description'),
        },
        shortcut: {
            status,
            label: keys && (portal ? keys : formatNativeBinding(keys, platform)),
            note: olderApp ? t('settingsDesktop.mainWindow.updateApp')
                : status === 'failed' ? t(portal ? 'settingsDesktop.mainWindow.desktopUnavailable' : 'settingsDesktop.mainWindow.unavailable')
                : refusal ?? notSaved('mainWindowShortcut')
                    ?? (inDesktopSettings ? t('settingsDesktop.mainWindow.inDesktopSettings')
                        : portal ? t('settingsDesktop.mainWindow.description') : null),
            editable: status === 'ready' && !inDesktopSettings,
        },
    };
}

export function MainWindowShortcutRows(props: Readonly<{
    state: MainWindowShortcutRowsState;
    onEnabledChange: (enabled: boolean) => void;
    onRecord: () => void;
}>) {
    const { settings, sectionRefs } = DESKTOP_SETTINGS;
    const { enabled, shortcut } = props.state;
    return (
        <SettingSection section={sectionRefs.mainWindow}>
            <ItemGroup title={t('settingsDesktop.mainWindow.title')}>
                {enabled ? (
                    <SettingRow
                        testID="settings-desktop-main-window-enabled"
                        setting={settings.mainWindowShortcutEnabled}
                        subtitle={enabled.note}
                        rightElement={<Switch accessibilityLabel={t('settingsDesktop.mainWindow.enabled')} value={enabled.value}
                            disabled={enabled.disabled} onValueChange={props.onEnabledChange} />}
                        showChevron={false}
                    />
                ) : null}
                <DesktopShortcutRow
                    testID="settings-desktop-main-window-shortcut"
                    setting={settings.mainWindowShortcut}
                    row={shortcut}
                    onRecord={props.onRecord}
                    recordTestID="settings-desktop-main-window-record"
                />
            </ItemGroup>
        </SettingSection>
    );
}

/** Mounted only in the desktop app: the one system-wide shortcut that shows or hides Happier's window. */
export const MainWindowShortcutSection = React.memo(function MainWindowShortcutSection() {
    const { shortcuts } = useDesktopShortcuts();
    const { setSetting } = useSettingActionFeedback();
    const [platform] = React.useState(resolveKeyboardPlatform);
    const [unsaved, setUnsaved] = React.useState<MainWindowSetting | null>(null);
    const snapshot = shortcuts.status === 'ready' ? shortcuts.value : null;

    const save = async (setting: MainWindowSetting, value: boolean | string) => {
        setUnsaved(null);
        const saved = await setSetting(DESKTOP_SETTINGS.settings[setting], value);
        if (!saved) setUnsaved(setting);
        return saved;
    };
    const record = async () => {
        const keys = await recordDesktopShortcut(DESKTOP_SETTINGS.settings.mainWindowShortcut, snapshot, platform);
        // The first keys turn the shortcut on; later ones leave the switch as the person set it.
        if (keys !== null && await save('mainWindowShortcut', keys) && !snapshot?.mainWindowShortcut) {
            await save('mainWindowShortcutEnabled', true);
        }
    };
    const start = (work: Promise<unknown>) => fireAndForget(work, { tag: 'MainWindowShortcutSection.shortcut' });
    return (
        <MainWindowShortcutRows
            state={projectMainWindowShortcut(shortcuts, platform, unsaved)}
            onEnabledChange={(enabled) => start(enabled && !snapshot?.mainWindowShortcut
                ? record() : save('mainWindowShortcutEnabled', enabled))}
            onRecord={() => start(record())}
        />
    );
});
