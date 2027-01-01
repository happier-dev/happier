import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { SettingRef } from '@/components/settings/catalog/settingDeclarations';
import { SettingRow } from '@/components/settings/shell/SettingRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { KeyCombinationHint } from '@/components/ui/keyboard/KeyHint';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { CaptureSettingsRead } from './useScreenCaptureSettings';

const ACTION_HEIGHT = 32;

export type DesktopShortcutRowState = Readonly<{
    status: CaptureSettingsRead<unknown>['status'];
    /** The person's keys, already in their platform spelling. */
    label: string | null;
    /** How the shortcut works or what stopped a new binding. */
    note: string | null;
    /** Off, the row explains and can't record (Wayland's instant window shortcut). */
    editable: boolean;
}>;

/** One system-wide shortcut: the keys as they are now, then the button that records new ones. */
export function DesktopShortcutRow(props: Readonly<{
    setting: SettingRef;
    row: DesktopShortcutRowState;
    onRecord: () => void;
    recordTestID: string;
    remove?: Readonly<{ onPress: () => void; testID: string }>;
    testID?: string;
    /** `ItemGroup` injects this into its direct children. */
    showDivider?: boolean;
}>) {
    const { setting, row } = props;
    const title = setting.title ?? t(setting.titleKey);
    return (
        <SettingRow
            testID={props.testID}
            setting={setting}
            showDivider={props.showDivider}
            subtitle={row.note ?? undefined}
            rightElement={(
                <View style={styles.actions}>
                    {row.label ? <KeyCombinationHint label={row.label} /> : <Text variant="meta" style={styles.unset}>{t(row.status === 'loading'
                        ? 'common.loading' : row.status === 'failed' ? 'common.unavailable' : 'screenCapture.settings.notSet')}</Text>}
                    {row.editable ? (
                        <RoundButton
                            size="small"
                            capsuleHeight={ACTION_HEIGHT}
                            display="secondary"
                            title={t('settingsKeyboard.setCommandButton')}
                            accessibilityLabel={t('settingsKeyboard.setCommandAccessibility', { command: title })}
                            onPress={props.onRecord}
                            testID={props.recordTestID}
                        />
                    ) : null}
                    {props.remove ? (
                        <RoundButton size="small" capsuleHeight={ACTION_HEIGHT} display="secondary"
                            title={t('common.remove')} accessibilityLabel={`${t('common.remove')} · ${title}`}
                            onPress={props.remove.onPress} testID={props.remove.testID} />
                    ) : null}
                </View>
            )}
            showChevron={false}
        />
    );
}

const styles = StyleSheet.create((theme) => ({
    actions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    unset: {
        color: theme.colors.text.secondary,
    },
}));
