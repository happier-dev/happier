import * as React from 'react';
import { View, Platform } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { type ActionSettingsActionId, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { ApprovalProfileActionDefaultV1 } from '@happier-dev/protocol/actions/actionReadOnlyProfile';
import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { VirtualizedItemList } from '@/components/ui/lists/VirtualizedItemList';
import { Text } from '@/components/ui/text/Text';
import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { machineAdministrationTargetsEqual } from '@/sync/domains/machines/administration/targetSelection';
import { useMachineAdministrationTargetSelection } from '@/sync/domains/machines/administration/useTargetSelection';
import { useSetting } from '@/sync/domains/state/storage';
import { t, usePreferredLanguage } from '@/text';

import {
    buildActionSettingsEntries,
    ACTION_SETTINGS_PROJECTION_SECTIONS,
    buildActionSettingsContributedActions,
    type ActionSettingsEntry,
} from './buildActionSettingsEntries';
import { groupActionSettingsEntriesByFamily } from './groupActionSettingsEntriesByFamily';
import { useActionPolicyWriter } from './useActionPolicyWriter';
import {
    listActionSettingsEntryStatusParts,
    resolveActionSettingsEntryStatusSummary,
} from './resolveActionSettingsEntryStatusSummary';
import { Icon } from '@/components/ui/icons/Icon';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { ApprovalProfilesSection } from './ApprovalProfilesSection';
import { useActionSettingsNarrowLayout } from './useActionSettingsNarrowLayout';
import { useActionSettingsAvailability } from './useActionSettingsAvailability';
import { ApprovalProfilePageHeader } from './ApprovalProfilePageHeader';
import { buildApprovalProfileSettingsRoute } from './approvalProfileSettingsRoute';
import { ACCOUNT_ACTION_SETTINGS_TARGET, approvalProfileControlsAction, useActionSettingsForTarget,
    type ActionSettingsTarget } from './actionSettingsTarget';
import { readActionSettingsEnablementDefinition } from './actionSettingsTargetSelection';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { PluginMark } from '@/components/settings/plugins/PluginMark';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { parseQualifiedPluginResourcePolicyId } from '@happier-dev/protocol/actions/actionSettings';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { getKeyboardCommand } from '@/keyboard/commands';
import { ActionShortcutKeys } from './ActionShortcut';

const ACTION_SETTINGS_SEGMENT_SIZE = 8;

type ActionSettingsVirtualizedItem =
    | Readonly<{ kind: 'action'; entry: ActionSettingsEntry; statusText: string; showsShortcut: boolean; isProfile: boolean }>
    | Readonly<{ kind: 'related'; entry: ActionSettingsEntry }>;

type ActionSettingsVirtualizedSegment = Readonly<{
    key: string;
    title?: string;
    titleKey: ReturnType<typeof groupActionSettingsEntriesByFamily>[number]['titleKey'];
    descriptionKey?: ReturnType<typeof groupActionSettingsEntriesByFamily>[number]['descriptionKey'];
    pluginId: string | null;
    installedPackage?: React.ComponentProps<typeof PluginMark>['installedPackage'];
    machineId?: string;
    serverId?: string;
    narrowLayout: boolean;
    items: readonly ActionSettingsVirtualizedItem[];
    first: boolean;
    last: boolean;
}>;

function buildActionSettingsVirtualizedSegments(params: Readonly<{
    sections: ReturnType<typeof groupActionSettingsEntriesByFamily>;
    entries: readonly ActionSettingsEntry[];
    settings: ActionsSettingsV1;
    account: ActionsSettingsV1;
    scmRemoteConfirmPolicy: unknown;
    target: ActionSettingsTarget;
    profile: ApprovalProfileV1 | null;
    installedPackagesById: Readonly<Record<string, React.ComponentProps<typeof PluginMark>['installedPackage']>> | undefined;
    machineId: string | undefined;
    serverId: string | undefined;
    narrowLayout: boolean;
}>): readonly ActionSettingsVirtualizedSegment[] {
    const entriesById = new Map(params.entries.map((entry) => [entry.actionId, entry]));
    const isProfile = params.target.kind === 'profile';
    const profilePreview = params.profile ? { account: params.account, profile: params.profile } : undefined;
    const actionDefault = params.settings.profileActionDefaults?.[0];
    return params.sections.flatMap((section) => {
        const items: ActionSettingsVirtualizedItem[] = section.entries.map((entry) => ({
            kind: 'action',
            entry,
            statusText: presentTargetStatus(
                getActionSettingsEntryStatusText(entry, params.settings, params.scmRemoteConfirmPolicy, profilePreview),
                params.target,
                params.profile,
                actionDefault,
                entry,
            ),
            showsShortcut: !isProfile && !parseQualifiedPluginResourcePolicyId(entry.actionId),
            isProfile,
        }));
        for (const actionId of section.relatedActionIds ?? []) {
            const related = entriesById.get(actionId);
            if (related) items.push({ kind: 'related', entry: related });
        }

        const firstItem = items[0];
        const pluginId = firstItem?.entry.kind !== 'host'
            ? (parseQualifiedPluginActionId(firstItem?.entry.actionId)
                ?? parseQualifiedPluginResourcePolicyId(firstItem?.entry.actionId))?.pluginId ?? null
            : null;
        const installedPackage = pluginId ? params.installedPackagesById?.[pluginId] : null;
        const segments: ActionSettingsVirtualizedSegment[] = [];
        for (let start = 0; start < items.length; start += ACTION_SETTINGS_SEGMENT_SIZE) {
            const first = start === 0;
            const last = start + ACTION_SETTINGS_SEGMENT_SIZE >= items.length;
            segments.push({
                key: `${section.key}:${start}`,
                ...(section.title === undefined ? {} : { title: section.title }),
                titleKey: section.titleKey,
                ...(section.descriptionKey ? { descriptionKey: section.descriptionKey } : {}),
                pluginId: first ? pluginId : null,
                ...(first && installedPackage !== undefined ? { installedPackage } : {}),
                machineId: params.machineId,
                serverId: params.serverId,
                narrowLayout: params.narrowLayout,
                items: items.slice(start, start + ACTION_SETTINGS_SEGMENT_SIZE),
                first,
                last,
            });
        }
        return segments;
    });
}

const stylesheet = StyleSheet.create((theme) => ({
    // In page flow the field sits in the column like Settings' own page search: no toolbar band or hairline.
    searchAfterProfiles: { marginTop: PAGE_LIST_METRICS.sectionGapPx },
    actionRightAccessory: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Platform.select({ ios: 8, default: 10 }),
    },
    actionStatusSubtitle: {
        color: theme.colors.text.secondary,
        fontSize: Platform.select({ ios: 12, default: 12 }),
        lineHeight: 16,
        marginTop: theme.space.s4,
    },
    actionConfigureIcon: {
        width: Platform.select({ ios: 24, default: 24 }),
        height: Platform.select({ ios: 24, default: 24 }),
        alignItems: 'center',
        justifyContent: 'center',
    },
}));

const ActionSettingsRowAccessory = React.memo(function ActionSettingsRowAccessory(props: Readonly<{
    entry: ActionSettingsEntry;
    testIDPrefix: string;
    /** Absent in a profile: profiles turn surfaces off one by one, never the whole Action. */
    onEnabledChange: ((enabled: boolean) => void) | null;
    /** Whether the row says its keys: an Account row of an Action the keyboard can run. */
    showsShortcut: boolean;
    narrowLayout: boolean;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    // The row opens the Action's details, where its shortcut is set; the enable switch acts independently.
    // A phone row keeps its one control beside the title; the keys stay on the Action's page there.
    const keyboardCommand = props.showsShortcut && !props.narrowLayout ? getKeyboardCommand(`action:${props.entry.actionId}`) : undefined;
    return (
        <View style={styles.actionRightAccessory}>
            {keyboardCommand ? <ActionShortcutKeys commandId={keyboardCommand.id} testID={`${props.testIDPrefix}:keys`} /> : null}
            {props.onEnabledChange ? (
                <Switch
                    testID={`${props.testIDPrefix}:enabled`}
                    accessibilityLabel={props.entry.title}
                    value={props.entry.enabled}
                    onValueChange={props.onEnabledChange}
                />
            ) : null}
            {props.narrowLayout && props.onEnabledChange ? null : (
                <View
                    testID={`${props.testIDPrefix}:configure`}
                    style={styles.actionConfigureIcon}
                    accessibilityRole="image"
                    accessibilityLabel={t('settingsActions.configureActionAccessibilityLabel')}
                >
                    <Icon name="caret-right" size={16} color={theme.colors.text.secondary} />
                </View>
            )}
        </View>
    );
});

const ActionSettingsEntryRow = React.memo(function ActionSettingsEntryRow(props: Readonly<{
    entry: ActionSettingsEntry;
    statusText: string;
    showsShortcut: boolean;
    isProfile: boolean;
    narrowLayout: boolean;
    onOpen: (actionId: ActionSettingsActionId) => void;
    onEnabledChange: (actionId: ActionSettingsActionId, enabled: boolean) => void;
}>) {
    const { entry, onEnabledChange, onOpen } = props;
    const actionTestIdPrefix = `settings-actions:action:${entry.actionId}`;
    const handleToggle = React.useCallback((nextValue: boolean) => {
        onEnabledChange(entry.actionId, nextValue);
    }, [entry.actionId, onEnabledChange]);
    const handlePress = React.useCallback(() => {
        onOpen(entry.actionId);
    }, [entry.actionId, onOpen]);
    return (
        <Item
            testID={actionTestIdPrefix}
            title={entry.title}
            subtitle={entry.description ?? undefined}
            subtitleAccessory={props.statusText ? (
                <Text
                    testID={`${actionTestIdPrefix}:status`}
                    style={stylesheet.actionStatusSubtitle}
                    numberOfLines={1}
                    ellipsizeMode="tail"
                >
                    {props.statusText}
                </Text>
            ) : null}
            rightElement={(
                <ActionSettingsRowAccessory
                    entry={entry}
                    testIDPrefix={actionTestIdPrefix}
                    onEnabledChange={props.isProfile ? null : handleToggle}
                    showsShortcut={props.showsShortcut}
                    narrowLayout={props.narrowLayout}
                />
            )}
            showChevron={false}
            rightElementOutsidePressable
            onPress={handlePress}
        />
    );
});

const ActionSettingsRelatedRow = React.memo(function ActionSettingsRelatedRow(props: Readonly<{
    entry: ActionSettingsEntry;
    onOpen: (actionId: ActionSettingsActionId) => void;
}>) {
    const { entry, onOpen } = props;
    const handlePress = React.useCallback(() => {
        onOpen(entry.actionId);
    }, [entry.actionId, onOpen]);
    return (
        <Item
            testID={`settings-actions:related:${entry.actionId}`}
            title={entry.title}
            subtitle={t('settingsActions.families.resources.related')}
            onPress={handlePress}
        />
    );
});

const ActionSettingsSegmentGroup = React.memo(function ActionSettingsSegmentGroup(props: Readonly<{
    segment: ActionSettingsVirtualizedSegment;
    onOpen: (actionId: ActionSettingsActionId) => void;
    onEnabledChange: (actionId: ActionSettingsActionId, enabled: boolean) => void;
}>) {
    const { segment } = props;
    return (
        <ItemGroup
            title={segment.first ? segment.title ?? t(segment.titleKey) : undefined}
            titleLeading={segment.pluginId ? (
                <PluginMark
                    title={segment.title ?? t(segment.titleKey)}
                    pluginId={segment.pluginId}
                    installedPackage={segment.installedPackage}
                    machineId={segment.machineId}
                    serverId={segment.serverId}
                    testID={`settings-actions:plugin:${segment.pluginId}:mark`}
                />
            ) : undefined}
            description={segment.first && segment.descriptionKey ? t(segment.descriptionKey) : undefined}
            virtualizedSegment={{ first: segment.first, last: segment.last }}
            selectableItemCountOverride={segment.items.length}
        >
            {segment.items.map((item) => item.kind === 'action' ? (
                <ActionSettingsEntryRow
                    key={item.entry.actionId}
                    entry={item.entry}
                    statusText={item.statusText}
                    showsShortcut={item.showsShortcut}
                    isProfile={item.isProfile}
                    narrowLayout={segment.narrowLayout}
                    onOpen={props.onOpen}
                    onEnabledChange={props.onEnabledChange}
                />
            ) : (
                <ActionSettingsRelatedRow
                    key={`related:${item.entry.actionId}`}
                    entry={item.entry}
                    onOpen={props.onOpen}
                />
            ))}
        </ItemGroup>
    );
});

const EMPTY_SEGMENTS: readonly ActionSettingsVirtualizedSegment[] = Object.freeze([]);

/** In a profile, each row says whose answer it shows: the Account's until this profile changes it. */
function presentTargetStatus(statusText: string, target: ActionSettingsTarget, profile: ApprovalProfileV1 | null,
    actionDefault: ApprovalProfileActionDefaultV1 | undefined, entry: ActionSettingsEntry): string {
    if (target.kind === 'account') return statusText;
    const definition = entry.kind === 'contributed' && actionDefault !== undefined
        ? readActionSettingsEnablementDefinition(entry.actionId, entry.targets[0]?.definition.contributedAction)
        : undefined;
    if (approvalProfileControlsAction(profile, actionDefault, entry.actionId, definition)) {
        return statusText ? t('workflows.triggers.guided.profile.profileValue', { value: statusText })
            : t('workflows.triggers.guided.profile.thisProfile');
    }
    return statusText ? t('workflows.triggers.guided.profile.accountValue', { value: statusText })
        : t('workflows.triggers.guided.profile.followsAccount');
}

function getActionSettingsEntryStatusText(
    entry: ActionSettingsEntry,
    settings: ActionsSettingsV1,
    scmRemoteConfirmPolicy: unknown,
    profilePreview: Parameters<typeof resolveActionSettingsEntryStatusSummary>[0]['profilePreview'],
): string {
    const statusSummary = resolveActionSettingsEntryStatusSummary({
        settings,
        profilePreview,
        actionId: entry.actionId,
        targets: entry.targets,
        scmRemoteConfirmPolicy,
    });
    return (
        listActionSettingsEntryStatusParts(statusSummary)
            .map((part) => part.labelKey === 'settingsActions.status.allOff'
                || part.labelKey === 'settingsActions.status.destructive'
                || part.labelKey === 'settingsActions.status.external'
                ? t(part.labelKey)
                : t(part.labelKey, { partial: part.partial }))
            .join(' · ')
    );
}

/**
 * Settings → Actions. With a profile `target` the same list edits that profile: rows read the Account's answer until
 * the profile changes them, and Account-only controls (placements, tool exposure, per-Machine choices) stay out.
 */
export const ActionsSettingsView = React.memo(function ActionsSettingsView(props: Readonly<{ target?: ActionSettingsTarget }>) {
    const target = props.target ?? ACCOUNT_ACTION_SETTINGS_TARGET;
    const router = useRouter();
    const styles = stylesheet;
    const narrowLayout = useActionSettingsNarrowLayout();
    const [searchQuery, setSearchQuery] = React.useState('');
    const targetSettings = useActionSettingsForTarget(target, { demandProfiles: true });
    const profile = targetSettings.profile;
    const writePolicy = useActionPolicyWriter(target);
    const scmRemoteConfirmPolicy = useSetting('scmRemoteConfirmPolicy');
    // Contributed actions are machine-local daemon declarations. The shared controller may
    // initialize one verified online machine, but host actions remain account-wide.
    const administrationTargetSelection = useMachineAdministrationTargetSelection(
        MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.actions,
    );
    const executionTarget = React.useMemo(() => {
        const selectedTarget = administrationTargetSelection.selectedTarget;
        const resolvedTarget = administrationTargetSelection.resolveExecutionTarget();
        return selectedTarget !== null
            && resolvedTarget !== null
            && machineAdministrationTargetsEqual(selectedTarget, resolvedTarget.target)
            ? resolvedTarget
            : null;
    }, [administrationTargetSelection]);
    // Do not retain prior inputs through target replacement. A contribution catalog belongs to
    // precisely one daemon, so a machine switch must remove the previous machine's rows first.
    const daemonMergedProjection = useDaemonMergedProjectionInputs({
        machineId: executionTarget?.machine.id ?? null,
        serverId: executionTarget?.serverId ?? null,
        enabled: executionTarget !== null,
        sections: ACTION_SETTINGS_PROJECTION_SECTIONS,
    });
    const contributedActions = React.useMemo(() => (
        executionTarget && daemonMergedProjection.inputs
            ? buildActionSettingsContributedActions(daemonMergedProjection.inputs.pluginProjectionById)
            : []
    ), [daemonMergedProjection.inputs, executionTarget]);

    const { settings, account } = targetSettings;
    const availability = useActionSettingsAvailability();

    const language = usePreferredLanguage();
    const entries = React.useMemo(() => buildActionSettingsEntries({
        query: searchQuery,
        settings,
        availability,
        contributedActions,
        translate: t,
    }), [availability, contributedActions, language, searchQuery, settings]);

    // Group actions into runtime FAMILY sections (FINALIZATION-PLAN §3.3) so the user can scan and
    // configure each family (browser, simulator, plugins, local services, …) together. The per-row
    // enable toggle + per-action approval controls (detail view) are unchanged.
    const pluginTitles = React.useMemo(() => new Map(
        Object.values(daemonMergedProjection.inputs?.pluginProjectionById ?? {})
            .map((plugin) => [plugin.pluginId, plugin.title] as const),
    ), [daemonMergedProjection.inputs]);
    const familySections = React.useMemo(
        () => groupActionSettingsEntriesByFamily(entries, pluginTitles),
        [entries, pluginTitles],
    );
    const installedPackagesById = daemonMergedProjection.inputs?.pluginProjectionV2?.installedPackagesById;
    const virtualizedSegments = React.useMemo(
        () => buildActionSettingsVirtualizedSegments({
            sections: familySections,
            entries,
            settings,
            account,
            scmRemoteConfirmPolicy,
            target,
            profile,
            installedPackagesById,
            machineId: executionTarget?.machine.id,
            serverId: executionTarget?.serverId,
            narrowLayout,
        }),
        [account, entries, executionTarget?.machine.id, executionTarget?.serverId, familySections, installedPackagesById, narrowLayout, profile, scmRemoteConfirmPolicy, settings, target],
    );

    const handleActionEnabledChange = useEventCallback((actionId: ActionSettingsActionId, enabled: boolean) => {
        void writePolicy({ actionId, change: { kind: 'enabled', enabled } });
    });

    const openActionDetails = useEventCallback((actionId: ActionSettingsActionId) => {
        router.push(target.kind === 'profile'
            ? `${buildApprovalProfileSettingsRoute(target.id)}/${encodeURIComponent(actionId)}`
            : `/settings/actions/${encodeURIComponent(actionId)}`);
    });

    const keyExtractor = React.useCallback((segment: ActionSettingsVirtualizedSegment) => segment.key, []);

    const renderSegment = React.useCallback(({ item: segment }: Readonly<{ item: ActionSettingsVirtualizedSegment }>) => (
        <ActionSettingsSegmentGroup
            segment={segment}
            onOpen={openActionDetails}
            onEnabledChange={handleActionEnabledChange}
        />
    ), [handleActionEnabledChange, openActionDetails]);

    return (
        <VirtualizedItemList
            testID="settings-actions:virtualized-list"
            data={target.kind === 'profile' && !profile ? EMPTY_SEGMENTS : virtualizedSegments}
            keyExtractor={keyExtractor}
            renderItem={renderSegment}
            ListHeaderComponent={(
                <>
                    {target.kind === 'profile' ? (
                        <ApprovalProfilePageHeader
                            profileRow={targetSettings.profileRow}
                            machineApprovalProfiles={targetSettings.machineApprovalProfiles}
                            write={writePolicy}
                            machineChip={(
                                <MachineAdministrationTargetSelector
                                    selection={administrationTargetSelection}
                                    testIDPrefix="settings.actions.administration.target"
                                    presentation="chip"
                                />
                            )}
                        />
                    ) : (
                        <>
                            <SettingsPageHeader
                                description={t('settings.actionsSubtitle')}
                                actions={(
                                    <MachineAdministrationTargetSelector
                                        selection={administrationTargetSelection}
                                        testIDPrefix="settings.actions.administration.target"
                                        presentation="chip"
                                    />
                                )}
                            />
                            <ApprovalProfilesSection
                                profileRows={targetSettings.profileRows}
                                machineApprovalProfiles={targetSettings.machineApprovalProfiles}
                                write={writePolicy}
                            />
                        </>
                    )}
                    {target.kind === 'profile' && !profile ? null : (
                        <CompactSearchField
                            // The search belongs to the actions below, so it opens a new section after the profiles.
                            style={styles.searchAfterProfiles}
                            placement="page"
                            value={searchQuery}
                            onChangeText={setSearchQuery}
                            placeholder={t('settingsActions.searchPlaceholder')}
                        />
                    )}
                    {virtualizedSegments.length === 0 && (target.kind === 'account' || profile) ? (
                        <ItemGroup>
                            <Item
                                testID="settings-actions:no-results"
                                title={t('settingsActions.noResults')}
                                mode="info"
                                showChevron={false}
                            />
                        </ItemGroup>
                    ) : null}
                </>
            )}
            initialNumToRender={6}
            maxToRenderPerBatch={4}
            windowSize={7}
            estimatedItemSize={560}
            recycleItems
            maintainVisibleContentPosition
        />
    );
});
