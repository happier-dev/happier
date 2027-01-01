import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { LeveledSettingDescriptorV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useLeveledSetting } from '@/hooks/settings/useLeveledSetting';
import type { LeveledSettingLeftover } from '@/hooks/settings/useLeveledSettingsPicker';
import { t } from '@/text';
import { useAppUpdateStatus } from '@/updates/useAppUpdateStatus';

import type { SharedSettingsPlace } from './DeclaredSettingRow';
import { LeveledSettingFailure } from './LeveledSettingRow';

type Props = Readonly<{
    leftover: LeveledSettingLeftover; testID: string; place: SharedSettingsPlace;
    onApprovalPending?: Parameters<typeof useLeveledSetting>[2];
}>;

/** The same where the choices stand in something authored, such as a Preset: taking one away is a change like any other there. */
export function AuthoredLeveledSettingLeftovers({ leftovers, testID, onTakeOut }: Readonly<{
    leftovers: readonly LeveledSettingLeftover[]; testID: string; onTakeOut: (id: string) => void;
}>) {
    return <View style={styles.boxes}>{leftovers.map(leftover => {
        const box = { leftover, testID: `${testID}:${leftover.id}` };
        return leftover.why === 'tooOld' ? <TooOld key={leftover.id} {...box} />
            : <Box key={leftover.id} {...box} action={<TakeAway testID={`${box.testID}.reset`} onPress={() => onTakeOut(leftover.id)} />} />;
    })}</View>;
}

/** The stored choices this page can't show as rows. Each stays as it is until somebody takes it away or updates the app. */
export function LeveledSettingLeftovers({ leftovers, testID, ...at }: Omit<Props, 'leftover'> & Readonly<{ leftovers: readonly LeveledSettingLeftover[] }>) {
    return <View style={styles.boxes}>
        {leftovers.map(leftover => <LeveledSettingLeftoverBox key={leftover.id} {...at} leftover={leftover} testID={`${testID}:${leftover.id}`} />)}
    </View>;
}

function LeveledSettingLeftoverBox(props: Props) {
    return props.leftover.why === 'tooOld' ? <TooOld {...props} /> : <WithoutItsPlugin {...props} />;
}

function TooOld({ leftover, testID }: Pick<Props, 'leftover' | 'testID'>) {
    const { model, run } = useAppUpdateStatus();
    const { action, state } = model.item;
    const updating = state === 'running';
    const offered = updating || action.kind === 'run' && action.verb !== 'retry';
    return <Box testID={testID} leftover={leftover} action={offered ? <RoundButton testID={`${testID}.update`} size="small" display="secondary"
        title={t(updating ? 'updates.row.updating' : 'common.update')} loading={updating} disabled={updating} onPress={run} /> : null} />;
}

// Nothing here can say what the stored value means, so it is never read as one.
const NOTHING_KNOWN: LeveledSettingDescriptorV1<undefined> = {
    defaultValue: undefined, scope: 'job', settingsTargets: ['home', 'team', 'group', 'project'], read: () => ({ ok: false }),
};

function WithoutItsPlugin({ leftover, testID, place, onApprovalPending }: Props) {
    const state = useLeveledSetting({ id: leftover.id, descriptor: NOTHING_KNOWN }, place, onApprovalPending);
    return <>
        <Box testID={testID} leftover={leftover} action={state.canEdit ? <TakeAway testID={`${testID}.reset`} saving={state.saving} onPress={state.reset} /> : null} />
        {state.failure ? <LeveledSettingFailure testID={testID} failure={state.failure} retry={state.retry} /> : null}
    </>;
}

function TakeAway({ testID, saving, onPress }: Readonly<{ testID: string; saving?: boolean; onPress: () => void }>) {
    return <RoundButton testID={testID} size="small" display="secondary" title={t('common.reset')} loading={saving} disabled={saving} onPress={onPress} />;
}

function Box({ testID, leftover, action }: Readonly<{ testID: string; leftover: LeveledSettingLeftover; action: React.ReactNode }>) {
    const { theme } = useUnistyles();
    return <View testID={testID} style={styles.box}>
        <Icon name="arrow-clockwise" size={18} color={theme.colors.text.secondary} />
        <View style={styles.words}>
            <Text variant="label" emphasis="medium" style={styles.title}>{leftover.name ? t('leveledSettings.more.from', { name: leftover.name }) : t('leveledSettings.more.here')}</Text>
            <Text variant="body" style={styles.text}>{leftover.why === 'otherAgent' ? t('leveledSettings.more.otherAgent', { name: leftover.name ?? '' }) : t(`leveledSettings.more.${leftover.why}`)}</Text>
        </View>
        {action}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    boxes: { gap: theme.space.s8 },
    box: { flexDirection: 'row', alignItems: 'center', gap: 13, padding: 14, borderRadius: 13, backgroundColor: theme.colors.surface.inset },
    words: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    text: { color: theme.colors.text.secondary },
}));
