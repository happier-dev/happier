import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import {
    MACHINE_APPEARANCE_TINTS,
    MACHINE_COMPLETION_QUICK_PROMPT_LIMIT,
    MACHINE_NOTIFICATION_SOUNDS,
    MACHINE_NOTIFICATION_VIBRATION_PATTERNS,
    MachineProfileV1Schema,
    readMachineTelemetryV1,
    resolveMachineAppearanceColor,
    resolveMachineProfileV1,
    type MachineAppearanceTint,
    type MachineNotificationSound,
    type MachineNotificationVibrationPattern,
    type MachineProfileV1,
} from '@happier-dev/protocol';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Switch } from '@/components/ui/forms/Switch';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Text, TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useSettingMutable } from '@/sync/domains/state/storage';
import { describeSleepInhibition } from '@/components/machines/sleepInhibitionText';
import { useMachineSleepInhibition } from './useMachineSleepInhibition';

const styles = StyleSheet.create(() => ({
    tintDot: {
        width: 18,
        height: 18,
        borderRadius: 9,
    },
    quickPromptContainer: {
        paddingHorizontal: 16,
        paddingVertical: 10,
    },
    quickPromptLabel: {
        fontSize: 13,
        marginBottom: 6,
    },
    quickPromptInput: {
        borderRadius: 8,
        borderWidth: StyleSheet.hairlineWidth,
        paddingHorizontal: 12,
        paddingVertical: 8,
        fontSize: 15,
    },
}));

const TINT_LABEL_KEYS: Readonly<Record<MachineAppearanceTint, Parameters<typeof t>[0]>> = {
    blue: 'machine.notifications.tintBlue',
    amber: 'machine.notifications.tintAmber',
    violet: 'machine.notifications.tintViolet',
    green: 'machine.notifications.tintGreen',
    rose: 'machine.notifications.tintRose',
};

const VIBRATION_LABEL_KEYS: Readonly<Record<MachineNotificationVibrationPattern, Parameters<typeof t>[0]>> = {
    short: 'machine.notifications.vibrationShort',
    double_long: 'machine.notifications.vibrationDoubleLong',
    none: 'machine.notifications.vibrationNone',
};

const SOUND_LABEL_KEYS: Readonly<Record<MachineNotificationSound, Parameters<typeof t>[0]>> = {
    default: 'machine.notifications.soundDefault',
    none: 'machine.notifications.soundNone',
};

function formatRelativeInteraction(lastInteractionAtMs: number | null, sampledAtMs: number): string {
    if (lastInteractionAtMs === null) return t('machine.notifications.unknown');
    const minutes = Math.max(0, Math.round((sampledAtMs - lastInteractionAtMs) / 60_000));
    if (minutes < 1) return t('machine.notifications.interactionJustNow');
    return t('machine.notifications.interactionMinutesAgo', { minutes });
}

export function MachineNotificationProfileSection(props: Readonly<{
    machineId: string;
    daemonState: unknown;
    serverId?: string | null;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const [profiles, setProfiles] = useSettingMutable('machineProfilesV1');
    const profile = resolveMachineProfileV1(profiles, props.machineId);
    const telemetry = readMachineTelemetryV1(props.daemonState);
    const sleep = useMachineSleepInhibition({
        machineId: props.machineId,
        serverId: props.serverId ?? null,
        telemeteredStatus: telemetry?.sleepInhibition ?? null,
    });
    const [openMenu, setOpenMenu] = React.useState<'tint' | 'vibration' | 'sound' | null>(null);
    const [quickPromptDrafts, setQuickPromptDrafts] = React.useState<string[]>([]);
    const profileQuickPromptSignature = profile.completionQuickPrompts.join('\u0000');

    React.useEffect(() => {
        setQuickPromptDrafts(Array.from({ length: MACHINE_COMPLETION_QUICK_PROMPT_LIMIT }, (_, index) => (
            profile.completionQuickPrompts[index] ?? ''
        )));
        // Reset drafts when switching machines or when the synced prompt set changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.machineId, profileQuickPromptSignature]);

    const update = React.useCallback((patch: Partial<MachineProfileV1>) => {
        const next = MachineProfileV1Schema.parse({ ...profile, ...patch });
        setProfiles({ ...(profiles ?? {}), [props.machineId]: next });
    }, [profile, profiles, props.machineId, setProfiles]);

    const commitQuickPromptDrafts = React.useCallback(() => {
        const next = MachineProfileV1Schema.parse({
            ...profile,
            completionQuickPrompts: quickPromptDrafts
                .map((prompt) => prompt.trim())
                .filter((prompt) => prompt.length > 0)
                .slice(0, MACHINE_COMPLETION_QUICK_PROMPT_LIMIT),
        }).completionQuickPrompts;
        if (next.join('\u0000') === profile.completionQuickPrompts.join('\u0000')) return;
        update({ completionQuickPrompts: next });
    }, [profile, quickPromptDrafts, update]);

    const extendSleep = (minutes: number) => {
        void sleep.extend(minutes);
    };

    const quickPromptValues = Array.from({ length: MACHINE_COMPLETION_QUICK_PROMPT_LIMIT }, (_, index) => quickPromptDrafts[index] ?? '');

    return (
        <>
            <ItemGroup title={t('machine.notifications.title')}>
                <Item
                    title={t('machine.notifications.strictLocalOnlyTitle')}
                    subtitle={profile.privacyMode === 'strict_local_only'
                        ? t('machine.notifications.strictLocalOnlyOnSubtitle')
                        : t('machine.notifications.strictLocalOnlyOffSubtitle')}
                    rightElement={(
                        <Switch
                            value={profile.privacyMode === 'strict_local_only'}
                            onValueChange={(value) => update({ privacyMode: value ? 'strict_local_only' : 'standard' })}
                        />
                    )}
                    showChevron={false}
                    onPress={() => update({ privacyMode: profile.privacyMode === 'strict_local_only' ? 'standard' : 'strict_local_only' })}
                />
                <Item
                    title={t('machine.notifications.longPressTitle')}
                    subtitle={profile.requireLongPressToSend
                        ? t('machine.notifications.longPressOnSubtitle')
                        : t('machine.notifications.longPressOffSubtitle')}
                    rightElement={(
                        <Switch
                            value={profile.requireLongPressToSend}
                            onValueChange={(value) => update({ requireLongPressToSend: value })}
                        />
                    )}
                    showChevron={false}
                    onPress={() => update({ requireLongPressToSend: !profile.requireLongPressToSend })}
                />
                <Item
                    title={t('machine.notifications.shareTelemetryTitle')}
                    subtitle={t('machine.notifications.shareTelemetrySubtitle')}
                    subtitleLines={3}
                    rightElement={(
                        <Switch
                            value={profile.shareMachineTelemetry}
                            onValueChange={(value) => update({ shareMachineTelemetry: value })}
                        />
                    )}
                    showChevron={false}
                    onPress={() => update({ shareMachineTelemetry: !profile.shareMachineTelemetry })}
                />
            </ItemGroup>

            <ItemGroup title={t('machine.notifications.appearanceTitle')}>
                <DropdownMenu
                    open={openMenu === 'tint'}
                    onOpenChange={(open) => setOpenMenu(open ? 'tint' : null)}
                    items={MACHINE_APPEARANCE_TINTS.map((tint) => ({
                        id: tint,
                        title: t(TINT_LABEL_KEYS[tint]),
                        icon: <View style={[styles.tintDot, { backgroundColor: resolveMachineAppearanceColor(tint) }]} />,
                    }))}
                    selectedId={profile.appearance.tint}
                    onSelect={(id) => {
                        if (!MACHINE_APPEARANCE_TINTS.includes(id as MachineAppearanceTint)) return;
                        update({ appearance: { ...profile.appearance, tint: id as MachineAppearanceTint } });
                        setOpenMenu(null);
                    }}
                    rowKind="item"
                    variant="selectable"
                    connectToTrigger
                    itemTrigger={{
                        title: t('machine.notifications.tintTitle'),
                        subtitle: t(TINT_LABEL_KEYS[profile.appearance.tint]),
                        icon: <View style={[styles.tintDot, { backgroundColor: resolveMachineAppearanceColor(profile.appearance.tint) }]} />,
                    }}
                />
                <DropdownMenu
                    open={openMenu === 'vibration'}
                    onOpenChange={(open) => setOpenMenu(open ? 'vibration' : null)}
                    items={MACHINE_NOTIFICATION_VIBRATION_PATTERNS.map((pattern) => ({
                        id: pattern,
                        title: t(VIBRATION_LABEL_KEYS[pattern]),
                    }))}
                    selectedId={profile.appearance.vibrationPattern}
                    onSelect={(id) => {
                        if (!MACHINE_NOTIFICATION_VIBRATION_PATTERNS.includes(id as MachineNotificationVibrationPattern)) return;
                        update({ appearance: { ...profile.appearance, vibrationPattern: id as MachineNotificationVibrationPattern } });
                        setOpenMenu(null);
                    }}
                    rowKind="item"
                    variant="selectable"
                    connectToTrigger
                    itemTrigger={{
                        title: t('machine.notifications.vibrationTitle'),
                        subtitle: t(VIBRATION_LABEL_KEYS[profile.appearance.vibrationPattern]),
                    }}
                />
                <DropdownMenu
                    open={openMenu === 'sound'}
                    onOpenChange={(open) => setOpenMenu(open ? 'sound' : null)}
                    items={MACHINE_NOTIFICATION_SOUNDS.map((sound) => ({
                        id: sound,
                        title: t(SOUND_LABEL_KEYS[sound]),
                    }))}
                    selectedId={profile.appearance.sound}
                    onSelect={(id) => {
                        if (!MACHINE_NOTIFICATION_SOUNDS.includes(id as MachineNotificationSound)) return;
                        update({ appearance: { ...profile.appearance, sound: id as MachineNotificationSound } });
                        setOpenMenu(null);
                    }}
                    rowKind="item"
                    variant="selectable"
                    connectToTrigger
                    itemTrigger={{
                        title: t('machine.notifications.soundTitle'),
                        subtitle: t(SOUND_LABEL_KEYS[profile.appearance.sound]),
                    }}
                />
            </ItemGroup>

            <ItemGroup title={t('machine.notifications.quickPromptsTitle')}>
                <View style={styles.quickPromptContainer}>
                    <Text style={[styles.quickPromptLabel, { color: theme.colors.text.secondary }]}>
                        {t('machine.notifications.quickPromptsSubtitle')}
                    </Text>
                </View>
                {quickPromptValues.map((value, index) => (
                    <View key={index} style={styles.quickPromptContainer}>
                        <Text style={[styles.quickPromptLabel, { color: theme.colors.text.secondary }]}>
                            {t('machine.notifications.quickPromptLabel', { index: index + 1 })}
                        </Text>
                        <TextInput
                            style={[
                                styles.quickPromptInput,
                                {
                                    color: theme.colors.text.primary,
                                    backgroundColor: theme.colors.input.background,
                                },
                            ]}
                            value={value}
                            onChangeText={(next) => setQuickPromptDrafts((current) => {
                                const copy = Array.from({ length: MACHINE_COMPLETION_QUICK_PROMPT_LIMIT }, (_, position) => current[position] ?? '');
                                copy[index] = next;
                                return copy;
                            })}
                            onEndEditing={commitQuickPromptDrafts}
                            onBlur={commitQuickPromptDrafts}
                            placeholder={t('machine.notifications.quickPromptPlaceholder')}
                            placeholderTextColor={theme.colors.input.placeholder}
                            maxLength={200}
                        />
                    </View>
                ))}
            </ItemGroup>

            <ItemGroup title={t('machine.notifications.telemetryTitle')}>
                <Item
                    title={t('machine.notifications.telemetryCpu')}
                    detail={telemetry?.cpuPercent != null ? `${telemetry.cpuPercent}%` : t('machine.notifications.unknown')}
                    showChevron={false}
                />
                <Item
                    title={t('machine.notifications.telemetrySleep')}
                    subtitle={sleep.presentation?.phase === 'indefinite' || sleep.presentation?.phase === 'expired'
                        ? t('machine.notifications.sleepNoExpiryExplanation')
                        : t('machine.notifications.sleepExpiryExplanation')}
                    subtitleLines={2}
                    detail={describeSleepInhibition(sleep.presentation)}
                    showChevron={false}
                />
                <Item
                    title={t('machine.notifications.telemetryLastInteraction')}
                    detail={telemetry
                        ? formatRelativeInteraction(telemetry.lastInteractionAtMs, telemetry.sampledAtMs)
                        : t('machine.notifications.unknown')}
                    showChevron={false}
                />
                <Item
                    title={t('machine.notifications.extendSleepOneHour')}
                    disabled={sleep.extending}
                    showChevron
                    onPress={() => extendSleep(60)}
                />
                <Item
                    title={t('machine.notifications.extendSleepTwoHours')}
                    disabled={sleep.extending}
                    showChevron
                    onPress={() => extendSleep(120)}
                />
            </ItemGroup>
        </>
    );
}
