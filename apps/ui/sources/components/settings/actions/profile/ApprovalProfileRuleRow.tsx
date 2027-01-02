import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ActionSettingsActionId, ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { Item } from '@/components/ui/lists/Item';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import type { ActionSettingsEntry } from '../buildActionSettingsEntries';
import { resolveApprovalProfileActionChoice, type ApprovalProfileActionChoice, type ApprovalProfileActionMode } from './approvalProfileActionChoice';

const MODE_TITLE_KEYS = {
    off: 'settingsActions.modes.off',
    ask_first: 'settingsActions.modes.askFirst',
    allowed: 'settingsActions.modes.allowed',
} as const;

/** What every rule row of one page reads. Its identity changes only with the settings, so a row is redrawn only then. */
export type ApprovalProfileRulesContext = Readonly<{
    settings: ActionsSettingsV1;
    account: ActionsSettingsV1;
    profile: ApprovalProfileV1;
    scmRemoteConfirmPolicy: unknown;
    /** A profile shared with this person to use, or a built-in one, shows its answers without controls. */
    readOnly: boolean;
    onOpen: (actionId: ActionSettingsActionId) => void;
    onChoose: (actionId: ActionSettingsActionId, choice: ApprovalProfileActionChoice, mode: ApprovalProfileActionMode) => void;
    onReset: (actionId: ActionSettingsActionId) => void;
}>;

/**
 * One Action a profile names: one answer for everyone who calls it, the per-caller answers on its own page. A row put
 * back to the default stays until Save, with no answer chosen, so it can be taken back by choosing one.
 */
export const ApprovalProfileRuleRow = React.memo(function ApprovalProfileRuleRow(props: Readonly<{
    entry: ActionSettingsEntry;
    /** How its callers differ, when they do ("Ask first: Agents · Off: CLI"); worked out only when the row shows it. */
    statusText: () => string;
    reset: boolean;
    narrowLayout: boolean;
    context: ApprovalProfileRulesContext;
}>) {
    const { context, entry, reset } = props;
    const testID = `settings-actions:action:${entry.actionId}`;
    const { account, profile, scmRemoteConfirmPolicy, settings } = context;
    const choice = React.useMemo(() => resolveApprovalProfileActionChoice({ entry, settings, account, profile, scmRemoteConfirmPolicy }),
        [account, entry, profile, scmRemoteConfirmPolicy, settings]);
    const off = profile.unlistedDefault === 'off';
    const note = reset ? t(off ? 'approvalProfilePage.resetOff' : 'approvalProfilePage.resetInherit')
        : choice?.value === null ? props.statusText() : null;
    const control = choice === null ? null : context.readOnly ? (
        <Text testID={`${testID}:mode:value`} style={styles.value}>
            {choice.value === null ? '' : t(MODE_TITLE_KEYS[choice.value])}
        </Text>
    ) : (
        <View style={styles.controls}>
            {/* On a phone the bar spans its line, which it shares with the button beside it. */}
            <View style={props.narrowLayout ? styles.modesNarrow : null}>
                <SegmentedTabBar
                    role="radiogroup"
                    segmentSizing="content"
                    accessibilityLabel={entry.title}
                    testIDPrefix={`${testID}:mode`}
                    tabs={choice.modes.map((id) => ({ id, label: t(MODE_TITLE_KEYS[id]) }))}
                    activeTabId={reset ? null : choice.value}
                    onSelectTab={(mode) => context.onChoose(entry.actionId, choice, mode)}
                />
            </View>
            {/* Keeps its place once pressed, so the segments beside it never move. */}
            <IconButton
                testID={`${testID}:reset`}
                iconName="x"
                variant="plain"
                disabled={reset}
                accessibilityLabel={t(off ? 'approvalProfilePage.remove' : 'workflows.triggers.guided.profile.useAccountSetting')}
                tooltip={t(off ? 'approvalProfilePage.remove' : 'workflows.triggers.guided.profile.useAccountSetting')}
                onPress={() => context.onReset(entry.actionId)}
            />
        </View>
    );
    return (
        <Item
            testID={testID}
            title={entry.title}
            subtitle={entry.description ?? undefined}
            subtitleAccessory={note ? <Text testID={`${testID}:status`} style={styles.note}>{note}</Text> : null}
            rightElement={control}
            rightElementOutsidePressable
            accessoryLayout={props.narrowLayout ? 'stacked' : 'inline'}
            showChevron={false}
            onPress={() => context.onOpen(entry.actionId)}
        />
    );
});

const styles = StyleSheet.create((theme) => ({
    controls: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    modesNarrow: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
    note: { ...Typography.variant('meta'), color: theme.colors.text.secondary, marginTop: theme.space.s4 },
    value: { ...Typography.variant('body'), color: theme.colors.text.secondary },
}));
