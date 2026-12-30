import * as React from 'react';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SettingRow } from '@/components/settings/shell/SettingRow';
import { DESKTOP_SETTINGS } from './desktopSettings';
import { Switch } from '@/components/ui/forms/Switch';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { useDesktopWindowChromePolicy } from '@/hooks/ui/useDesktopWindowChromePolicy';
import { getDesktopWindowChromePolicy, type DesktopWindowChromePolicy } from '@/utils/platform/desktopWindowBridge';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { t } from '@/text';

export function DesktopWindowChromeSetting() {
    const policy = useDesktopWindowChromePolicy();
    if (policy.readFailed) {
        return (
            <ItemGroup>
                <SettingRow
                    testID="settings-desktop-native-title-bar"
                    setting={DESKTOP_SETTINGS.settings.nativeTitleBar}
                    subtitle={t('common.requestFailed')}
                    rightElement={(
                        <TextLinkButton
                            testID="settings-desktop-native-title-bar-retry"
                            label={t('common.retry')}
                            onPress={() => { void getDesktopWindowChromePolicy(); }}
                        />
                    )}
                    showChevron={false}
                />
            </ItemGroup>
        );
    }
    return policy.canSetNativeTitleBar === true ? <NativeTitleBarSetting policy={policy} /> : null;
}

function NativeTitleBarSetting({ policy }: Readonly<{ policy: DesktopWindowChromePolicy }>) {
    const { setSetting } = useSettingActionFeedback();
    const [writing, setWriting] = React.useState(false);

    return (
        <ItemGroup>
        <SettingRow
            testID="settings-desktop-native-title-bar"
            setting={DESKTOP_SETTINGS.settings.nativeTitleBar}
            subtitle={t(policy.nativeTitleBarPersistenceError
                ? 'settingsDesktop.nativeTitleBarPersistenceFailed'
                : policy.nativeTitleBarRestartRequired
                    ? 'settingsDesktop.nativeTitleBarRestartRequired'
                    : 'settingsDesktop.nativeTitleBarSubtitle')}
            rightElement={(
                <Switch
                    accessibilityLabel={t('settingsDesktop.nativeTitleBarTitle')}
                    value={policy.useNativeTitleBar ?? (policy.strategy === 'native-windows-frame')}
                    disabled={writing}
                    onValueChange={async (enabled) => {
                        setWriting(true);
                        try {
                            await setSetting(DESKTOP_SETTINGS.settings.nativeTitleBar, enabled);
                        }
                        finally { setWriting(false); }
                    }}
                />
            )}
            showChevron={false}
        />
        </ItemGroup>
    );
}
