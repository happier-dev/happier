import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SESSION_PERMISSION_MODES } from '@happier-dev/protocol/sessions/metadata/permission-modes';
import { SessionAgentSpawnPolicyV1Schema, type SessionAgentSpawnPolicyV1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';

import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { machineReachForKind, MachineReachSection, type MachineReachKind } from '@/components/machines/policy/MachineReachSection';
import { useMachineDriveReach } from '@/components/machines/policy/useMachineDriveReach';
import { SettingAnchor, SettingRow } from '@/components/settings/shell/SettingRow';
import type { Href } from 'expo-router';
import { ACTIONS_CREATE_SESSION_SETTINGS } from '@/components/settings/actions/actionsSettings';
import { useSettingActionWriter } from '@/components/settings/catalog/useSettingActionWriter';
import { t, type TranslationKey } from '@/text';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { SessionAgentStartAllowListsControls } from './SessionAgentStartAllowListsControls';

const stylesheet = StyleSheet.create(() => ({
    optionIcon: {
        width: 32,
        height: 32,
        alignItems: 'center',
        justifyContent: 'center',
    },
}));

type BooleanPolicyKey = {
    [K in keyof SessionAgentSpawnPolicyV1]: SessionAgentSpawnPolicyV1[K] extends boolean ? K : never;
}[keyof SessionAgentSpawnPolicyV1];

type PolicyToggleDefinition = Readonly<{
    key: BooleanPolicyKey;
    titleKey: TranslationKey;
    subtitleKey: TranslationKey;
}>;

const POLICY_TOGGLE_DEFINITIONS: readonly PolicyToggleDefinition[] = [
    {
        key: 'allowCustomDirectory',
        titleKey: 'settingsActions.spawnPolicy.toggles.allowCustomDirectory.title',
        subtitleKey: 'settingsActions.spawnPolicy.toggles.allowCustomDirectory.subtitle',
    },
    {
        key: 'allowBackendTargetOverride',
        titleKey: 'settingsActions.spawnPolicy.toggles.allowBackendTargetOverride.title',
        subtitleKey: 'settingsActions.spawnPolicy.toggles.allowBackendTargetOverride.subtitle',
    },
    {
        key: 'allowModelOverride',
        titleKey: 'settingsActions.spawnPolicy.toggles.allowModelOverride.title',
        subtitleKey: 'settingsActions.spawnPolicy.toggles.allowModelOverride.subtitle',
    },
    {
        key: 'allowPermissionModeOverride',
        titleKey: 'settingsActions.spawnPolicy.toggles.allowPermissionModeOverride.title',
        subtitleKey: 'settingsActions.spawnPolicy.toggles.allowPermissionModeOverride.subtitle',
    },
    {
        key: 'allowAgentModeOverride',
        titleKey: 'settingsActions.spawnPolicy.toggles.allowAgentModeOverride.title',
        subtitleKey: 'settingsActions.spawnPolicy.toggles.allowAgentModeOverride.subtitle',
    },
    {
        key: 'allowConfigOptionOverrides',
        titleKey: 'settingsActions.spawnPolicy.toggles.allowConfigOptionOverrides.title',
        subtitleKey: 'settingsActions.spawnPolicy.toggles.allowConfigOptionOverrides.subtitle',
    },
    {
        key: 'allowProfileOverride',
        titleKey: 'settingsActions.spawnPolicy.toggles.allowProfileOverride.title',
        subtitleKey: 'settingsActions.spawnPolicy.toggles.allowProfileOverride.subtitle',
    },
    {
        // Enforced at agent-start admission (`admitAgentStartV1`, refusal `policy_denied_field`).
        key: 'allowEnvironmentVariables',
        titleKey: 'settingsActions.spawnPolicy.toggles.allowEnvironmentVariables.title',
        subtitleKey: 'settingsActions.spawnPolicy.toggles.allowEnvironmentVariables.subtitle',
    },
    {
        key: 'allowConnectedServicesOverride',
        titleKey: 'settingsActions.spawnPolicy.toggles.allowConnectedServicesOverride.title',
        subtitleKey: 'settingsActions.spawnPolicy.toggles.allowConnectedServicesOverride.subtitle',
    },
    {
        key: 'allowMcpSelectionOverride',
        titleKey: 'settingsActions.spawnPolicy.toggles.allowMcpSelectionOverride.title',
        subtitleKey: 'settingsActions.spawnPolicy.toggles.allowMcpSelectionOverride.subtitle',
    },
    {
        key: 'allowTranscriptStorageOverride',
        titleKey: 'settingsActions.spawnPolicy.toggles.allowTranscriptStorageOverride.title',
        subtitleKey: 'settingsActions.spawnPolicy.toggles.allowTranscriptStorageOverride.subtitle',
    },
] as const;

const PERMISSION_CEILING_OPTIONS = [
    {
        mode: 'default',
        titleKey: 'settingsActions.spawnPolicy.permissionCeiling.options.default.title',
        subtitleKey: 'settingsActions.spawnPolicy.permissionCeiling.options.default.subtitle',
    },
    {
        mode: 'acceptEdits',
        titleKey: 'settingsActions.spawnPolicy.permissionCeiling.options.acceptEdits.title',
        subtitleKey: 'settingsActions.spawnPolicy.permissionCeiling.options.acceptEdits.subtitle',
    },
    {
        mode: 'bypassPermissions',
        titleKey: 'settingsActions.spawnPolicy.permissionCeiling.options.bypassPermissions.title',
        subtitleKey: 'settingsActions.spawnPolicy.permissionCeiling.options.bypassPermissions.subtitle',
    },
    {
        mode: 'plan',
        titleKey: 'settingsActions.spawnPolicy.permissionCeiling.options.plan.title',
        subtitleKey: 'settingsActions.spawnPolicy.permissionCeiling.options.plan.subtitle',
    },
    {
        mode: 'read-only',
        titleKey: 'settingsActions.spawnPolicy.permissionCeiling.options.read-only.title',
        subtitleKey: 'settingsActions.spawnPolicy.permissionCeiling.options.read-only.subtitle',
    },
    {
        mode: 'safe-yolo',
        titleKey: 'settingsActions.spawnPolicy.permissionCeiling.options.safe-yolo.title',
        subtitleKey: 'settingsActions.spawnPolicy.permissionCeiling.options.safe-yolo.subtitle',
    },
    {
        mode: 'yolo',
        titleKey: 'settingsActions.spawnPolicy.permissionCeiling.options.yolo.title',
        subtitleKey: 'settingsActions.spawnPolicy.permissionCeiling.options.yolo.subtitle',
    },
] as const satisfies readonly {
    mode: (typeof SESSION_PERMISSION_MODES)[number];
    titleKey: TranslationKey;
    subtitleKey: TranslationKey;
}[];

export function normalizeSessionAgentSpawnPolicy(raw: unknown): SessionAgentSpawnPolicyV1 {
    return SessionAgentSpawnPolicyV1Schema.parse(raw);
}

function buildPermissionCeilingItems(iconColor: string): readonly DropdownMenuItem[] {
    const styles = stylesheet;
    const icon = (name: IconName) => (
        <View style={styles.optionIcon}>
            <Icon name={name} size={20} color={iconColor} />
        </View>
    );

    return [
        {
            id: 'inherit',
            testID: 'settings-actions:session-spawn-policy:permissionCeiling:inherit',
            title: t('settingsActions.spawnPolicy.permissionCeiling.options.inherit.title'),
            subtitle: t('settingsActions.spawnPolicy.permissionCeiling.options.inherit.subtitle'),
            icon: icon('git-branch'),
        },
        ...PERMISSION_CEILING_OPTIONS.map((option) => ({
            id: option.mode,
            testID: `settings-actions:session-spawn-policy:permissionCeiling:${option.mode}`,
            title: t(option.titleKey),
            subtitle: t(option.subtitleKey),
            icon: icon('shield'),
        })),
    ] satisfies readonly DropdownMenuItem[];
}

function parsePermissionCeilingSelection(itemId: string): SessionAgentSpawnPolicyV1['permissionCeiling'] {
    if (itemId === 'inherit') return null;
    return (SESSION_PERMISSION_MODES as readonly string[]).includes(itemId)
        ? itemId as SessionAgentSpawnPolicyV1['permissionCeiling']
        : null;
}

export type SessionAgentSpawnPolicyControlsProps = Readonly<{
    rawPolicy: unknown;
    rawAllowLists: unknown;
    disabled?: boolean;
}>;

export const SessionAgentSpawnPolicyControls = React.memo(function SessionAgentSpawnPolicyControls(
    props: SessionAgentSpawnPolicyControlsProps,
) {
    const { theme } = useUnistyles();
    const [permissionCeilingOpen, setPermissionCeilingOpen] = React.useState(false);
    const policy = React.useMemo(() => normalizeSessionAgentSpawnPolicy(props.rawPolicy), [props.rawPolicy]);
    const writeSetting = useSettingActionWriter();
    const disabled = props.disabled === true;
    const permissionCeilingItems = React.useMemo(
        () => buildPermissionCeilingItems(theme.colors.text.secondary),
        [theme.colors.text.secondary],
    );

    const reach = useMachineDriveReach();
    const rule = reach.data?.rule;
    const writeReach = reach.update;
    const reachOptions = React.useMemo(() => [
        { id: 'any' as const, label: t('settingsActions.spawnPolicy.machineReach.options.any'),
            description: t(MACHINE_REACH_DESCRIPTION_KEYS.any) },
        { id: 'own_machine' as const, label: t('settingsActions.spawnPolicy.machineReach.options.ownMachine'),
            description: t(MACHINE_REACH_DESCRIPTION_KEYS.own_machine) },
        { id: 'machines' as const, label: t('settingsActions.spawnPolicy.machineReach.options.machines'),
            description: t(MACHINE_REACH_DESCRIPTION_KEYS.machines) },
    ], []);
    const handleReachKind = React.useCallback((kind: MachineReachKind) => {
        if (kind !== rule?.kind) writeReach(machineReachForKind(kind));
    }, [rule?.kind, writeReach]);
    const handleReachMachines = React.useCallback((machineIds: readonly string[]) => {
        writeReach(machineReachForKind('machines', machineIds));
    }, [writeReach]);

    return (
        <>
        {rule && !reach.failed ? <MachineReachSection
            testID="settings-actions:session-spawn-policy:machineReach"
            title={t('settingsActions.spawnPolicy.machineReach.sectionTitle')}
            description={t('settingsActions.spawnPolicy.machineReach.sectionDescription')}
            machineIds={rule.kind === 'machines' ? rule.machineIds : null}
            disabled={disabled || reach.busy}
            onChangeMachineIds={handleReachMachines}
            choice={(
                <SegmentedChoiceItem
                    testID="settings-actions:session-spawn-policy:machineReach:row"
                    testIDPrefix="settings-actions:session-spawn-policy:machineReach:choice"
                    title={t('settingsActions.spawnPolicy.machineReach.title')}
                    options={reachOptions}
                    value={rule.kind}
                    disabled={disabled || reach.busy}
                    onChange={handleReachKind}
                />
            )}
        /> : <ItemGroup title={t('settingsActions.spawnPolicy.machineReach.sectionTitle')}>
            <Item
                title={t(reach.failed ? 'common.retry' : 'common.loading')}
                onPress={reach.failed ? reach.retry : undefined}
            />
        </ItemGroup>}
        <ItemGroup
            title={t('settingsActions.spawnPolicy.title')}
            description={t('settingsActions.spawnPolicy.footer')}
        >
            {POLICY_TOGGLE_DEFINITIONS.map((definition) => (
                <SettingRow
                    key={definition.key}
                    testID={`settings-actions:session-spawn-policy:${definition.key}:row`}
                    setting={ACTIONS_CREATE_SESSION_SETTINGS.settings[definition.key]}
                    mode="interactive"
                    disabled={disabled}
                    showChevron={false}
                    rightElement={(
                        <Switch
                            testID={`settings-actions:session-spawn-policy:${definition.key}`}
                            value={policy[definition.key]}
                            disabled={disabled}
                            onValueChange={(next) => { void writeSetting(ACTIONS_CREATE_SESSION_SETTINGS.settings[definition.key], next); }}
                        />
                    )}
                />
            ))}
            <SettingAnchor setting={ACTIONS_CREATE_SESSION_SETTINGS.settings.permissionCeiling}>
                <DropdownMenu
                    open={permissionCeilingOpen}
                    onOpenChange={(next) => {
                        if (!disabled) setPermissionCeilingOpen(next);
                    }}
                    variant="selectable"
                    search={false}
                    selectedId={policy.permissionCeiling ?? 'inherit'}
                    showCategoryTitles={false}
                    items={permissionCeilingItems}
                    onSelect={(itemId) => { void writeSetting(ACTIONS_CREATE_SESSION_SETTINGS.settings.permissionCeiling,
                        parsePermissionCeilingSelection(itemId)); }}
                    itemTrigger={{
                        title: t(ACTIONS_CREATE_SESSION_SETTINGS.settings.permissionCeiling.titleKey),
                        subtitle: t('settingsActions.spawnPolicy.permissionCeiling.subtitle'),
                        itemProps: {
                            testID: 'settings-actions:session-spawn-policy:permissionCeiling',
                            disabled,
                        },
                    }}
                />
            </SettingAnchor>
            <SessionAgentStartAllowListsControls rawAllowLists={props.rawAllowLists} disabled={disabled} />
        </ItemGroup>
        </>
    );
});

const MACHINE_REACH_DESCRIPTION_KEYS = {
    any: 'settingsActions.spawnPolicy.machineReach.descriptions.any',
    own_machine: 'settingsActions.spawnPolicy.machineReach.descriptions.ownMachine',
    machines: 'settingsActions.spawnPolicy.machineReach.descriptions.machines',
} as const satisfies Record<MachineReachKind, TranslationKey>;

/**
 * Another Action that starts agent work (a review, an execution run, a delegation) follows the same agent-start
 * rules, which live on Create session; its page says so once and leads there with the rule that applies now.
 */
export const AgentStartRulesLink = React.memo(function AgentStartRulesLink(props: Readonly<{ rawPolicy: unknown }>) {
    const router = useRouter();
    const reach = normalizeSessionAgentSpawnPolicy(props.rawPolicy).machineReach.kind;
    const route = ACTIONS_CREATE_SESSION_SETTINGS.subpage?.route;
    return (
        <ItemGroup title={t('settingsActions.spawnPolicy.governed.title')} description={t('settingsActions.spawnPolicy.governed.description')}>
            <Item
                testID="settings-actions:agent-start-rules"
                icon={<Icon name="shield" />}
                title={t('settingsActions.spawnPolicy.governed.row')}
                subtitle={t(MACHINE_REACH_DESCRIPTION_KEYS[reach])}
                showChevron
                onPress={typeof route === 'string' ? () => router.push(route as Href) : undefined}
            />
        </ItemGroup>
    );
});
