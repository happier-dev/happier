import * as React from 'react';
import { View, Platform } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { isActionGloballyEnabledByActionsSettingsV1, type ActionSettingsActionId, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { resetApprovalProfileActionV1 } from '@happier-dev/protocol/actions/actionAudiencePolicy';
import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { VirtualizedItemList } from '@/components/ui/lists/VirtualizedItemList';
import { Text } from '@/components/ui/text/Text';
import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { useSetting, useSettingsSelector } from '@/sync/domains/state/storage';
import { t, usePreferredLanguage } from '@/text';

import {
    buildActionSettingsEntries,
    listCurrentActionSettingsIds,
    listRetainedActionSettingsIds,
    type ActionSettingsContributedAction,
    type ActionSettingsEntry,
} from './buildActionSettingsEntries';
import { ActionPicker, ActionPickerFact } from './picker/ActionPicker';
import { buildActionPickerManageCatalog, type ActionPickerItem } from './picker/actionPickerCatalog';
import type { ActionPickerSelection } from './picker/actionPickerSelection';
import { readActionSettingsEnablementDefinition } from './actionSettingsTargetSelection';
import { groupActionSettingsEntriesByFamily } from './groupActionSettingsEntriesByFamily';
import { useActionPolicyWriter } from './useActionPolicyWriter';
import {
    listActionSettingsEntryStatusParts,
    resolveActionSettingsEntryStatusSummary,
    type ActionSettingsEntryStatusTarget,
} from './resolveActionSettingsEntryStatusSummary';
import { Icon } from '@/components/ui/icons/Icon';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { ApprovalProfilesSection } from './ApprovalProfilesSection';
import { useActionSettingsNarrowLayout } from './useActionSettingsNarrowLayout';
import { useActionSettingsContributions, type PluginCategoryMark } from './useActionSettingsContributions';
import { useActionSettingsAvailability } from './useActionSettingsAvailability';
import { ApprovalProfilePageFooter, ApprovalProfilePageHeader } from './ApprovalProfilePageHeader';
import { addReadOnlyActions, readOnlyProfileActionIds } from './profile/addApprovalProfileActions';
import { showAddApprovalProfileActions } from './profile/AddApprovalProfileActionsModal';
import { setApprovalProfileActionChoice } from './profile/approvalProfileActionChoice';
import { ApiTokenSettingsScope } from '@/components/settings/apiTokens/collection/ApiTokenSettingsScope';
import { ApprovalProfileConnectionsNotice, ApprovalProfileUsedBy } from './ApprovalProfileConnections';
import { ApprovalProfileDraftBar } from './profile/ApprovalProfileDraftBar';
import { ApprovalProfileRuleRow, type ApprovalProfileRulesContext } from './profile/ApprovalProfileRuleRow';
import { ApprovalProfileDefaultRow, ApprovalProfileRulesHeading } from './profile/ApprovalProfileRulesSection';
import { buildApprovalProfileSettingsRoute } from './approvalProfileSettingsRoute';
import { ACCOUNT_ACTION_SETTINGS_TARGET, approvalProfileSetsAction, useActionSettingsForTarget,
    type ActionSettingsTarget } from './actionSettingsTarget';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { PluginMark } from '@/components/settings/plugins/PluginMark';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { parseQualifiedPluginResourcePolicyId } from '@happier-dev/protocol/actions/actionSettings';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { getKeyboardCommand } from '@/keyboard/commands';
import { ActionShortcutKeys } from './ActionShortcut';

const ACTION_SETTINGS_SEGMENT_SIZE = 8;
/** A profile's rules fit in view without one; the settings lists' shared step. */
const SEARCH_THRESHOLD = 8;

/** A profile's page lists its rules; the Account page is the shared Action list (`ActionPicker` in manage mode). */
type ActionSettingsVirtualizedItem = Readonly<{ entry: ActionSettingsEntry; statusText: () => string; reset: boolean }>;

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
    /** A profile's categories are labels inside its one list of rules, with how many rules each holds. */
    ruleCount: number;
    items: readonly ActionSettingsVirtualizedItem[];
    first: boolean;
    last: boolean;
}>;

function buildActionSettingsVirtualizedSegments(params: Readonly<{
    sections: ReturnType<typeof groupActionSettingsEntriesByFamily>;
    settings: ActionsSettingsV1;
    account: ActionsSettingsV1;
    scmRemoteConfirmPolicy: unknown;
    profile: ApprovalProfileV1 | null;
    savedProfile: ApprovalProfileV1 | null;
    installedPackagesById: Readonly<Record<string, React.ComponentProps<typeof PluginMark>['installedPackage']>> | undefined;
    machineId: string | undefined;
    serverId: string | undefined;
    narrowLayout: boolean;
}>): readonly ActionSettingsVirtualizedSegment[] {
    const profilePreview = params.profile ? { account: params.account, profile: params.profile } : undefined;
    return params.sections.flatMap((section) => {
        const items: ActionSettingsVirtualizedItem[] = section.entries.map((entry) => ({
            entry,
            // Only a row whose callers differ shows it, so it is worked out there.
            statusText: () => getActionSettingsEntryStatusText(entry, params.settings, params.scmRemoteConfirmPolicy, profilePreview),
            reset: params.savedProfile !== null && !approvalProfileSetsAction(params.profile, entry.actionId),
        }));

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
                ruleCount: items.length,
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
    ruleCount: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    // The shared list fills the page below the shell and scrolls the page's head with its rows.
    accountList: { flex: 1, minHeight: 0 },
    actionConfigureIcon: {
        width: Platform.select({ ios: 24, default: 24 }),
        height: Platform.select({ ios: 24, default: 24 }),
        alignItems: 'center',
        justifyContent: 'center',
    },
}));

/** The row's own controls, from plain values: a change to another Action leaves it as it is. */
const ActionSettingsRowAccessory = React.memo(function ActionSettingsRowAccessory(props: Readonly<{
    actionId: string;
    title: string;
    enabled: boolean;
    testIDPrefix: string;
    onEnabledChange: (enabled: boolean) => void;
    onOpen: () => void;
    /** Whether the row says its keys: an Account row of an Action the keyboard can run. */
    showsShortcut: boolean;
    narrowLayout: boolean;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    // The row opens the Action's details, where its shortcut is set; the enable switch acts independently.
    // A phone row keeps its one control beside the title; the keys stay on the Action's page there.
    const keyboardCommand = props.showsShortcut && !props.narrowLayout ? getKeyboardCommand(`action:${props.actionId}`) : undefined;
    return (
        <View style={styles.actionRightAccessory}>
            {keyboardCommand ? <ActionShortcutKeys commandId={keyboardCommand.id} testID={`${props.testIDPrefix}:keys`} /> : null}
            <Switch
                testID={`${props.testIDPrefix}:enabled`}
                accessibilityLabel={props.title}
                value={props.enabled}
                onValueChange={props.onEnabledChange}
            />
            {props.narrowLayout ? null : (
                // The switch keeps this end outside the row's press target, so the arrow opens the Action itself, for a
                // pointer only: the row is the one button the keyboard and assistive technology meet.
                <HappierPressable
                    testID={`${props.testIDPrefix}:configure`}
                    style={styles.actionConfigureIcon}
                    accessible={false}
                    accessibilityLabel={t('settingsActions.configureActionAccessibilityLabel')}
                    tabIndex={-1}
                    preserveFocusOnPress
                    onPress={props.onOpen}
                >
                    <Icon name="caret-right" size={16} color={theme.colors.text.secondary} />
                </HappierPressable>
            )}
        </View>
    );
});

const ActionSettingsSegmentGroup = React.memo(function ActionSettingsSegmentGroup(props: Readonly<{
    segment: ActionSettingsVirtualizedSegment;
    rules: ApprovalProfileRulesContext | null;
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
            titleRole="label"
            titleAccessory={segment.first ? <Text variant="meta" style={stylesheet.ruleCount}>{String(segment.ruleCount)}</Text> : undefined}
            virtualizedSegment={{ first: segment.first, last: segment.last }}
            selectableItemCountOverride={segment.items.length}
        >
            {props.rules ? segment.items.map((item) => (
                <ApprovalProfileRuleRow
                    key={item.entry.actionId}
                    entry={item.entry}
                    statusText={item.statusText}
                    reset={item.reset}
                    narrowLayout={segment.narrowLayout}
                    context={props.rules!}
                />
            )) : null}
        </ItemGroup>
    );
});

const EMPTY_SEGMENTS: readonly ActionSettingsVirtualizedSegment[] = Object.freeze([]);
const EMPTY_ENTRIES: readonly ActionSettingsEntry[] = Object.freeze([]);
const NOTHING_CHOSEN: ActionPickerSelection = Object.freeze({ families: [], ids: [] });
const noChoice = () => {};
type AccountActionRow = Readonly<{
    actionId: ActionSettingsActionId;
    title: string;
    targets: readonly ActionSettingsEntryStatusTarget[];
}>;

function readAccountActionEnabled(row: AccountActionRow, settings: ActionsSettingsV1): boolean {
    return isActionGloballyEnabledByActionsSettingsV1(row.actionId, settings, settings.profileActionDefaults
        ? readActionSettingsEnablementDefinition(row.actionId, row.targets[0]?.definition.contributedAction)
        : undefined);
}

/**
 * Settings → Actions on the Account (plan U5, "One list for every host"): the shared Action list in manage mode. Each row
 * keeps the Account's enable switch, its keys and a caret, says what the Account answers among its facts, and
 * opens the Action's page. The page's head and the profiles scroll with the rows.
 */
const AccountActionsList = React.memo(function AccountActionsList(props: Readonly<{
    settings: ActionsSettingsV1;
    availability: ReturnType<typeof useActionSettingsAvailability>;
    scmRemoteConfirmPolicy: unknown;
    contributedActions: readonly ActionSettingsContributedAction[];
    pluginTitles: ReadonlyMap<string, string>;
    narrowLayout: boolean;
    onOpen: (actionId: ActionSettingsActionId) => void;
    onEnabledChange: (actionId: ActionSettingsActionId, enabled: boolean) => void;
    renderPluginMark: PluginCategoryMark;
    head: React.ReactNode;
}>) {
    const { availability, contributedActions, narrowLayout, onEnabledChange, pluginTitles, scmRemoteConfirmPolicy, settings } = props;
    // Which Actions there are changes with the catalog, the chosen Machine, or a setting kept for an Action this app no
    // longer lists. Each mounted row subscribes to its own displayed facts.
    // Keyed by the same rule the rows are built with (which kept plugin Actions are listed), and by the language titles are in.
    const currentIds = React.useMemo(() => listCurrentActionSettingsIds(contributedActions), [contributedActions]);
    const kept = JSON.stringify(listRetainedActionSettingsIds(settings, currentIds).map(id => [
        id, settings.callerSurfacePolicies?.foreign_session_html?.[id] !== undefined,
    ]));
    const language = usePreferredLanguage();
    const latest = React.useRef(settings);
    latest.current = settings;
    const { catalog, entriesById } = React.useMemo(() => {
        const entries = buildActionSettingsEntries({ query: '', settings: latest.current, availability, contributedActions, translate: t });
        return {
            catalog: buildActionPickerManageCatalog(entries, contributedActions, pluginTitles, t),
            entriesById: new Map<string, AccountActionRow>(entries.map(({ actionId, title, targets }) => [actionId, {
                actionId,
                title,
                targets: targets.map(({ id, definition, state }) => ({ id, definition, state: state === 'unavailable' ? state : 'on' })),
            }])),
        };
    }, [availability, contributedActions, kept, language, pluginTitles]);
    const renderControl = React.useCallback((item: ActionPickerItem) => {
        const row = entriesById.get(item.id);
        return row ? <AccountActionControl row={row} narrowLayout={narrowLayout} onEnabledChange={onEnabledChange} onOpen={props.onOpen} /> : null;
    }, [entriesById, narrowLayout, onEnabledChange, props.onOpen]);
    const renderStatus = React.useCallback((id: string) => {
        const row = entriesById.get(id);
        return row ? <AccountActionStatus row={row} /> : null;
    }, [entriesById]);
    // Read only by Show only › Ask first or Off, on the rows a search left.
    const resultOf = React.useCallback((id: string, settings: ActionsSettingsV1) => {
        const entry = entriesById.get(id);
        if (!entry) return null;
        if (!readAccountActionEnabled(entry, settings)) return 'off' as const;
        const summary = resolveActionSettingsEntryStatusSummary({
            settings, actionId: entry.actionId, scmRemoteConfirmPolicy,
            targets: entry.targets.filter(target => target.definition.kind === 'surface'),
        });
        if (summary.askFirstCount > 0) return 'ask_first' as const;
        return summary.allowedCount === 0 && summary.offCount > 0 ? 'off' as const : 'allowed' as const;
    }, [entriesById, scmRemoteConfirmPolicy]);
    const manage = React.useMemo(() => ({ onOpen: (id: string) => props.onOpen(id as ActionSettingsActionId), renderControl,
        head: props.head }), [props.head, props.onOpen, renderControl]);
    return (
        <View style={stylesheet.accountList}>
            <ActionPicker testID="settings-actions:list" catalog={catalog} value={NOTHING_CHOSEN} onChange={noChoice}
                resultOf={resultOf} manage={manage} renderStatus={renderStatus} renderCategoryMark={props.renderPluginMark} later="followAccount" />
        </View>
    );
});

const AccountActionControl = React.memo(function AccountActionControl(props: Readonly<{
    row: AccountActionRow;
    narrowLayout: boolean;
    onEnabledChange: (actionId: ActionSettingsActionId, enabled: boolean) => void;
    onOpen: (actionId: ActionSettingsActionId) => void;
}>) {
    const { row, onEnabledChange, onOpen } = props;
    const { actionId, title } = row;
    const enabled = useSettingsSelector(settings => settings.actionsSettingsV1.actions[actionId]?.enabled !== false,
        ['actionsSettingsV1'], 'accountActionControl');
    const onToggle = React.useCallback((enabled: boolean) => onEnabledChange(actionId, enabled), [actionId, onEnabledChange]);
    const open = React.useCallback(() => onOpen(actionId), [actionId, onOpen]);
    return (
        <ActionSettingsRowAccessory
            actionId={actionId}
            title={title}
            enabled={enabled}
            testIDPrefix={`settings-actions:action:${actionId}`}
            onEnabledChange={onToggle}
            onOpen={open}
            showsShortcut={!parseQualifiedPluginResourcePolicyId(actionId)}
            narrowLayout={props.narrowLayout}
        />
    );
});

/** What the Account answers for the Action, on the row's line of facts; an untouched row says nothing. */
const AccountActionStatus = React.memo(function AccountActionStatus({ row }: Readonly<{ row: AccountActionRow }>) {
    usePreferredLanguage();
    const text = useSettingsSelector(({ actionsSettingsV1: settings, scmRemoteConfirmPolicy }) => {
        return getActionSettingsEntryStatusText(row, settings, scmRemoteConfirmPolicy, undefined);
    }, ['actionsSettingsV1', 'scmRemoteConfirmPolicy'], 'accountActionStatus');
    return text ? <ActionPickerFact testID={`settings-actions:action:${row.actionId}:status`}>{text}</ActionPickerFact> : null;
});

function getActionSettingsEntryStatusText(
    entry: Readonly<{ actionId: ActionSettingsActionId; targets: readonly ActionSettingsEntryStatusTarget[] }>,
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
        listActionSettingsEntryStatusParts(statusSummary, profilePreview ? 'callers' : 'departures')
            .map((part) => part.labelKey === 'settingsActions.status.allOff'
                || part.labelKey === 'settingsActions.status.destructive'
                || part.labelKey === 'settingsActions.status.external'
                ? t(part.labelKey)
                : t(part.labelKey, { partial: part.partial }))
            .join(' · ')
    );
}

/**
 * Settings → Actions. With a profile `target` the page lists only that profile's own rules, over one line that says what
 * every other Action does. Its edits wait in a draft until Save; Account-only controls (placements, tool exposure,
 * per-Machine choices) stay out.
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
    const { selection: administrationTargetSelection, executionTarget, inputs: contributionInputs, contributedActions, pluginTitles, renderPluginMark } = useActionSettingsContributions();

    const { settings, account } = targetSettings;
    const availability = useActionSettingsAvailability();

    const language = usePreferredLanguage(target.kind !== 'account');
    const savedProfile = targetSettings.profileRow?.profile ?? null;
    // The Account page's list builds its own rows; only a profile's page lists entries here.
    const allEntries = React.useMemo(() => target.kind === 'account' || !profile ? EMPTY_ENTRIES : buildActionSettingsEntries({
        query: searchQuery,
        settings,
        availability,
        contributedActions,
        translate: t,
    }), [availability, contributedActions, language, profile, searchQuery, settings, target.kind]);
    // A saved profile lists what it names, a rule put back to the default included until Save; a built-in one what it allows.
    const entries = React.useMemo(() => target.kind === 'account' ? EMPTY_ENTRIES
        : allEntries.filter((entry) => savedProfile ? approvalProfileSetsAction(profile, entry.actionId)
            || approvalProfileSetsAction(savedProfile, entry.actionId) : entry.enabled),
    [allEntries, profile, savedProfile, target.kind]);

    const unlistedCount = React.useMemo(() => target.kind === 'account' || !profile ? 0
        : [...listCurrentActionSettingsIds(contributedActions)].filter((id) => !approvalProfileSetsAction(profile, id)).length,
    [contributedActions, profile, target.kind]);

    // Group actions into runtime FAMILY sections (FINALIZATION-PLAN §3.3) so the user can scan and
    // configure each family (browser, simulator, plugins, local services, …) together. The per-row
    // enable toggle + per-action approval controls (detail view) are unchanged.
    const familySections = React.useMemo(
        () => groupActionSettingsEntriesByFamily(entries, pluginTitles),
        [entries, pluginTitles],
    );
    const installedPackagesById = contributionInputs?.pluginProjectionV2?.installedPackagesById;
    const virtualizedSegments = React.useMemo(
        () => buildActionSettingsVirtualizedSegments({
            sections: familySections,
            settings,
            account,
            scmRemoteConfirmPolicy,
            profile,
            savedProfile,
            installedPackagesById,
            machineId: executionTarget?.machine.id,
            serverId: executionTarget?.serverId,
            narrowLayout,
        }),
        [account, executionTarget?.machine.id, executionTarget?.serverId, familySections, installedPackagesById, narrowLayout, profile, savedProfile, scmRemoteConfirmPolicy, settings],
    );

    const handleActionEnabledChange = useEventCallback((actionId: ActionSettingsActionId, enabled: boolean) => {
        void writePolicy({ actionId, change: { kind: 'enabled', enabled } });
    });

    const openActionDetails = useEventCallback((actionId: ActionSettingsActionId) => {
        router.push(target.kind === 'profile'
            ? `${buildApprovalProfileSettingsRoute(target.id)}/${encodeURIComponent(actionId)}`
            : `/settings/actions/${encodeURIComponent(actionId)}`);
    });

    const canEdit = targetSettings.profileCapabilities?.canEdit === true;
    const chooseRule = useEventCallback((...[actionId, choice, mode]: Parameters<ApprovalProfileRulesContext['onChoose']>) => {
        void writePolicy({ edit: (current, currentAccount) => setApprovalProfileActionChoice({ account: currentAccount, profile: current, actionId, choice, mode }) });
    });
    const resetRule = useEventCallback((actionId: ActionSettingsActionId) => {
        void writePolicy({ edit: (current) => resetApprovalProfileActionV1(current, actionId) });
    });
    const rules = React.useMemo<ApprovalProfileRulesContext | null>(() => profile ? {
        settings, account, profile, scmRemoteConfirmPolicy, readOnly: !canEdit, onOpen: openActionDetails, onChoose: chooseRule, onReset: resetRule,
    } : null, [account, canEdit, chooseRule, openActionDetails, profile, resetRule, scmRemoteConfirmPolicy, settings]);
    const addActions = useEventCallback(() => {
        if (profile) showAddApprovalProfileActions({ profile, account, contributedActions, pluginTitles, renderPluginMark, onDone: (edit) => { void writePolicy({ edit }); } });
    });
    // The Account page's head, kept between renders so the list's rows and sections stay as they are.
    const accountHead = React.useMemo(() => target.kind !== 'account' ? null : (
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
    ), [administrationTargetSelection, target.kind, targetSettings.machineApprovalProfiles, targetSettings.profileRows, writePolicy]);
    const searching = searchQuery.trim().length > 0;
    const showsSearch = searching || entries.length > SEARCH_THRESHOLD;

    const keyExtractor = React.useCallback((segment: ActionSettingsVirtualizedSegment) => segment.key, []);

    const renderSegment = React.useCallback(({ item: segment }: Readonly<{ item: ActionSettingsVirtualizedSegment }>) => (
        <ActionSettingsSegmentGroup segment={segment} rules={rules} />
    ), [rules]);

    if (target.kind === 'account') {
        return (
            <AccountActionsList
                settings={settings}
                availability={availability}
                scmRemoteConfirmPolicy={scmRemoteConfirmPolicy}
                contributedActions={contributedActions}
                pluginTitles={pluginTitles}
                narrowLayout={narrowLayout}
                onOpen={openActionDetails}
                onEnabledChange={handleActionEnabledChange}
                renderPluginMark={renderPluginMark}
                head={accountHead}
            />
        );
    }

    // Only its owner's keys can use a profile, so nobody else's page reads theirs.
    const owned = targetSettings.profileRow?.access === 'owner';
    const page = (
        <VirtualizedItemList
            testID="settings-actions:virtualized-list"
            data={!profile ? EMPTY_SEGMENTS : virtualizedSegments}
            keyExtractor={keyExtractor}
            renderItem={renderSegment}
            ListHeaderComponent={(
                <>
                    {(
                        <>
                            <ApprovalProfilePageHeader
                                profileRow={targetSettings.profileRow}
                                builtIn={targetSettings.profileRow ? null : profile}
                                edited={profile}
                                machineApprovalProfiles={targetSettings.machineApprovalProfiles}
                                load={targetSettings.profileStatus}
                                onRetry={targetSettings.retryProfile}
                                write={writePolicy}
                                machineChip={(
                                    <MachineAdministrationTargetSelector
                                        selection={administrationTargetSelection}
                                        testIDPrefix="settings.actions.administration.target"
                                        presentation="chip"
                                    />
                                )}
                            />
                            {/* Stopped connections and Retry come before everything they no longer follow. */}
                            {owned && profile ? <ApprovalProfileConnectionsNotice profileId={profile.id} /> : null}
                            {targetSettings.profileRow ? (
                                <ApprovalProfileDraftBar profileRow={targetSettings.profileRow} account={account}
                                    contributedActions={contributedActions} write={writePolicy} />
                            ) : null}
                            {profile ? (
                                <ApprovalProfileRulesHeading profile={profile} count={searching ? null : entries.length}
                                    readActionCount={canEdit ? readOnlyProfileActionIds().length : null}
                                    onAdd={canEdit ? addActions : null}
                                    onAddReads={() => { void writePolicy({ edit: addReadOnlyActions }); }} />
                            ) : null}
                        </>
                    )}
                    {!profile || !showsSearch ? null : (
                        <CompactSearchField
                            // The search belongs to the actions below, so it opens a new section after the profiles.
                            style={styles.searchAfterProfiles}
                            placement="page"
                            value={searchQuery}
                            onChangeText={setSearchQuery}
                            placeholder={t('settingsActions.searchPlaceholder')}
                        />
                    )}
                    {virtualizedSegments.length === 0 && searching ? (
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
            ListFooterComponent={profile && targetSettings.profileRow ? (
                <>
                    <ApprovalProfileDefaultRow profile={profile} unlistedCount={unlistedCount} disabled={!canEdit}
                        onChange={(next) => {
                            void writePolicy({ edit: ({ unlistedDefault: _previous, ...current }) => next === 'off'
                                ? { ...current, unlistedDefault: 'off' } : current });
                        }} />
                    {/* What the profile does comes first, then who it reaches (lab r4 `p-edit`). */}
                    {owned ? <ApprovalProfileUsedBy profileId={profile.id} /> : null}
                    <ApprovalProfilePageFooter profile={targetSettings.profileRow.profile}
                        machineApprovalProfiles={targetSettings.machineApprovalProfiles} write={writePolicy} />
                </>
            ) : null}
            initialNumToRender={6}
            maxToRenderPerBatch={4}
            windowSize={7}
            estimatedItemSize={560}
            recycleItems
            maintainVisibleContentPosition
        />
    );
    return owned ? <ApiTokenSettingsScope>{page}</ApiTokenSettingsScope> : page;
});
