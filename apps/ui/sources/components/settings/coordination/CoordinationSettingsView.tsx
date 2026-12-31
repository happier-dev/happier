import * as React from 'react';
import { ExchangeCheckInBannerPreview } from '@/components/sessions/pending/ExchangeCheckInBanner';
import { View, type ScrollView } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { COORDINATOR_KEEP_VALUES, resolveCoordinatorKeepDefault } from '@happier-dev/protocol/account/settings/accountSettings';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { isMorningBriefOn } from '@/components/workflows/brief/morningBrief';
import { showMorningBriefSheet, useMorningBriefSchedule } from '@/components/workflows/brief/MorningBriefSheet';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { FieldButton } from '@/components/workflows/triggers/WorkflowTriggerBlock';
import { showOnlyCoordinatorsInSessionList } from '@/components/sessions/shell/search/useSessionListViewFilters';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { useRoleMark } from '@/components/roles/catalog/useRoleMark';
import { WorkSettingRow } from '@/components/settings/levels/WorkSettingRow';
import { LeveledSettingPlaceLinks } from '@/components/settings/levels/LeveledSettingPlaceLinks';
import { SettingAnchor, SettingRow, SettingSection } from '@/components/settings/shell/SettingRow';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { listRolesByOrigin } from '@/components/roles/catalog/roleOrigins';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { useSettingMutable } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { parseCheckInTurns, withNeverPause } from './coordinationCheckIn';
import { COORDINATION_SETTINGS } from './coordinationSettings';
import { CoordinationFollowPreferences } from './CoordinationFollowPreferences';
import { CoordinatorKeepListPreview } from './CoordinatorKeepPreviews';

const SETTINGS = COORDINATION_SETTINGS.settings;
const DEFAULT_CHECK_IN_TURNS = settingsDefaults.coordinationAutonomousCheckIn.afterTurns ?? 1;

const FIXED_KEEP_TITLES = {
    list_pin: 'settingsCoordination.keepList',
    none: 'settingsCoordination.keepNone',
} as const satisfies Record<(typeof COORDINATOR_KEEP_VALUES)[number], string>;

export const CoordinationSettingsView = React.memo(function CoordinationSettingsView() {
    const popoverBoundaryRef = React.useRef<ScrollView>(null);
    return (
        <ItemList ref={popoverBoundaryRef} style={{ paddingTop: 0 }}>
            <SettingsPageHeader description={t('settingsCoordination.pageDescription')} />
            <ShowCoordinatorsGroup />
            <LeveledSettingPlaceLinks testID="settings-coordination-place" />
            <WhileAgentsWorkGroup popoverBoundaryRef={popoverBoundaryRef} />
            <HowWorkStartsGroup popoverBoundaryRef={popoverBoundaryRef} />
            <NewCoordinatorsGroup popoverBoundaryRef={popoverBoundaryRef} />
            <CoordinationFollowPreferences popoverBoundaryRef={popoverBoundaryRef} />
            <MorningBriefGroup />
            <CheckInGroup />
        </ItemList>
    );
});

/** The session list narrowed to coordinators. */
function ShowCoordinatorsGroup() {
    const { theme } = useUnistyles();
    const router = useRouter();
    const showCoordinators = React.useCallback(() => {
        showOnlyCoordinatorsInSessionList();
        router.navigate('/');
    }, [router]);
    return (
        <ItemGroup>
            <Item
                testID="settings-coordination-show-coordinators"
                icon={<Icon name="tree-structure" size={20} color={theme.colors.text.secondary} />}
                title={t('settingsCoordination.showCoordinators')}
                subtitle={t('settingsCoordination.showCoordinatorsDescription')}
                subtitleLines={0}
                showChevron
                onPress={showCoordinators}
            />
        </ItemGroup>
    );
}

const ME = { kind: 'me' } as const;

function WhileAgentsWorkGroup(props: Readonly<{ popoverBoundaryRef: React.RefObject<ScrollView | null> }>) {
    return (
        <SettingSection section={COORDINATION_SETTINGS.sectionRefs.whileAgentsWork}>
            <ItemGroup title={t('leveledSettings.whileAgentsWork')}>
                <SettingAnchor setting={SETTINGS.helperQuietReport}>
                    <WorkSettingRow id="coordinationHelperQuietReport" testID="settings-coordination-helper-quiet" place={ME} popoverBoundaryRef={props.popoverBoundaryRef} />
                </SettingAnchor>
            </ItemGroup>
        </SettingSection>
    );
}

function HowWorkStartsGroup(props: Readonly<{ popoverBoundaryRef: React.RefObject<ScrollView | null> }>) {
    return (
        <SettingSection section={COORDINATION_SETTINGS.sectionRefs.howWorkStarts}>
            <ItemGroup title={t('leveledSettings.howWorkStarts')}>
                <SettingAnchor setting={SETTINGS.bigWork}>
                    <WorkSettingRow id="coordinationBigWork" testID="settings-coordination-big-work" place={ME} popoverBoundaryRef={props.popoverBoundaryRef} />
                </SettingAnchor>
                <SettingAnchor setting={SETTINGS.saveAsTasks}>
                    <WorkSettingRow id="coordinationSaveAsTasks" testID="settings-coordination-save-as-tasks" place={ME} popoverBoundaryRef={props.popoverBoundaryRef} />
                </SettingAnchor>
            </ItemGroup>
        </SettingSection>
    );
}

function NewCoordinatorsGroup(props: Readonly<{ popoverBoundaryRef: React.RefObject<ScrollView | null> }>) {
    const [keep, setKeep] = useSettingMutable('coordinationCoordinatorKeep');
    const [suggestProjectRule, setSuggestProjectRule] = useSettingMutable('coordinationCoordinatorSuggestProjectRule');
    const [suggestHomeRule, setSuggestHomeRule] = useSettingMutable('coordinationCoordinatorSuggestHomeRule');
    const [answersWorkerQuestions, setAnswersWorkerQuestions] = useSettingMutable('coordinationCoordinatorAnswersWorkerQuestions');
    return (
        <SettingSection section={COORDINATION_SETTINGS.sectionRefs.newCoordinatorDefaults}>
            <ItemGroup
                title={t(SETTINGS.newCoordinatorRole.sectionTitleKey ?? 'settingsCoordination.newCoordinatorDefaults')}
                description={t('settingsCoordination.newCoordinatorsDescription')}
            >
                <RoleRow popoverBoundaryRef={props.popoverBoundaryRef} />
                <SettingAnchor setting={SETTINGS.newCoordinatorKeep}>
                    <Item
                        testID="settings-coordination-keep"
                        title={t(SETTINGS.newCoordinatorKeep.titleKey)}
                        subtitle={t('settingsCoordination.keepDescription')}
                        subtitleLines={0}
                        accessoryLayout="stacked"
                        showChevron={false}
                        rightElement={<View style={styles.keepControls}>
                            <SelectionTiles
                                variant="visual"
                                tileSizing="fill"
                                accessibilityLabel={t(SETTINGS.newCoordinatorKeep.titleKey)}
                                testIdPrefix="settings-coordination-keep"
                                value={resolveCoordinatorKeepDefault(keep)}
                                onChange={(next) => { if (next) setKeep(next); }}
                                options={COORDINATOR_KEEP_VALUES.map((value) => ({
                                    id: value,
                                    title: t(FIXED_KEEP_TITLES[value]),
                                    preview: <CoordinatorKeepListPreview pinned={value === 'list_pin'} />,
                                }))}
                            />
                        </View>}
                    />
                </SettingAnchor>
                <SettingRow
                    testID="settings-coordination-suggest-project-rule"
                    setting={SETTINGS.suggestProjectRule}
                    subtitle={t('settingsCoordination.suggestProjectRuleDescription')}
                    subtitleLines={0}
                    showChevron={false}
                    rightElement={<Switch
                        accessibilityLabel={t(SETTINGS.suggestProjectRule.titleKey)}
                        value={suggestProjectRule}
                        onValueChange={setSuggestProjectRule}
                    />}
                />
                <SettingRow
                    testID="settings-coordination-suggest-home-rule"
                    setting={SETTINGS.suggestHomeRule}
                    subtitle={t('settingsCoordination.suggestHomeRuleDescription')}
                    subtitleLines={0}
                    showChevron={false}
                    rightElement={<Switch
                        accessibilityLabel={t(SETTINGS.suggestHomeRule.titleKey)}
                        value={suggestHomeRule}
                        onValueChange={setSuggestHomeRule}
                    />}
                />
                <SettingRow
                    testID="settings-coordination-answers-worker-questions"
                    setting={SETTINGS.newCoordinatorAnswersWorkerQuestions}
                    subtitle={t('settingsCoordination.answersWorkerQuestionsDescription')}
                    subtitleLines={0}
                    showChevron={false}
                    rightElement={<Switch
                        accessibilityLabel={t(SETTINGS.newCoordinatorAnswersWorkerQuestions.titleKey)}
                        value={answersWorkerQuestions}
                        onValueChange={setAnswersWorkerQuestions}
                    />}
                />
            </ItemGroup>
        </SettingSection>
    );
}

/** The role a new coordinator starts with, chosen from the same Role catalog every role picker reads. */
function RoleRow(props: Readonly<{ popoverBoundaryRef: React.RefObject<ScrollView | null> }>) {
    const [roleId, setRoleId] = useSettingMutable('coordinationCoordinatorRoleId');
    const [open, setOpen] = React.useState(false);
    const catalog = useRoleCatalog();
    const mark = useRoleMark();
    const choices = catalog.entries.filter((entry) => entry.role.enabled || entry.roleId === roleId);
    const selected = choices.find((entry) => entry.roleId === roleId);
    const items: DropdownMenuItem[] = [
        ...listRolesByOrigin(choices).map(({ entry, category }) => ({ id: entry.roleId, title: roleDisplayName(entry.role), category, icon: mark(entry.role, 20, entry.roleId) })),
        ...(catalog.status === 'loading' ? [{ id: 'status', title: t('common.loading'), disabled: true }] : []),
        ...(catalog.status === 'failed' ? [{ id: 'status', title: t('roles.settings.loadFailed'), disabled: true }, { id: 'retry', title: t('common.retry') }] : []),
    ];
    return (
        <SettingAnchor setting={SETTINGS.newCoordinatorRole}>
            <DropdownMenu
                testID="settings-coordination-role"
                open={open}
                onOpenChange={setOpen}
                variant="selectable"
                search={false}
                selectedId={selected ? roleId : null}
                showCategoryTitles
                matchTriggerWidth={true}
                connectToTrigger={true}
                rowKind="item"
                popoverBoundaryRef={props.popoverBoundaryRef}
                itemTrigger={{
                    title: t(SETTINGS.newCoordinatorRole.titleKey),
                    subtitle: t('settingsCoordination.roleDescription'),
                    showSelectedSubtitle: false,
                    detailFormatter: () => selected ? roleDisplayName(selected.role) : (
                        catalog.status === 'loading' ? t('common.loading')
                            : catalog.status === 'failed' ? t('roles.settings.loadFailed')
                                : t('common.unavailable')
                    ),
                    field: selected ? { leading: mark(selected.role, 16, selected.roleId) } : undefined,
                    itemProps: { subtitleLines: 0 },
                }}
                items={items}
                onSelect={(id) => {
                    if (id === 'retry') { catalog.refresh(); return; }
                    if (id === 'status') return;
                    setRoleId(id);
                    setOpen(false);
                }}
            />
        </SettingAnchor>
    );
}

/** The person's own brief: a field with its time, or the way to pick one. It is an ordinary schedule, not a preference. */
function MorningBriefGroup() {
    const { schedule } = useMorningBriefSchedule();
    const label = t('morningBrief.name');
    return (
        <ItemGroup title={t('morningBrief.section')}>
            <Item
                testID="settings-coordination-morning-brief"
                title={label}
                subtitle={t('morningBrief.settingBody')}
                subtitleLines={0}
                showChevron={false}
                rightElement={<FieldButton testID="settings-coordination-morning-brief-time" label={label} onPress={showMorningBriefSheet}
                    value={schedule && isMorningBriefOn(schedule) ? formatTriggerSummary(schedule.trigger) : t('morningBrief.pick')} />}
            />
        </ItemGroup>
    );
}

function CheckInGroup() {
    const [checkIn, setCheckIn] = useSettingMutable('coordinationAutonomousCheckIn');
    const neverPause = checkIn.afterTurns === null;
    // Never pause keeps no count; turning it off brings back the one shown, so the stepper never goes blank.
    const lastTurns = React.useRef(checkIn.afterTurns ?? DEFAULT_CHECK_IN_TURNS);
    if (checkIn.afterTurns !== null) lastTurns.current = checkIn.afterTurns;
    return (
        <SettingSection section={COORDINATION_SETTINGS.sectionRefs.checkIn}>
            <ItemGroup title={t('settingsCoordination.checkInTitle')} description={t('settingsCoordination.checkInDescription')}>
                <SettingAnchor setting={SETTINGS.autonomousCheckIn}>
                    <FieldValueItem
                        testID="settings-coordination-pause-after"
                        fieldTestID="settings-coordination-pause-after-input"
                        title={t('settingsCoordination.pauseAfter')}
                        subtitle={neverPause ? t('settingsCoordination.pauseAfterOff') : t('settingsCoordination.pauseAfterDescription')}
                        subtitleLines={0}
                        kind="integer"
                        stepper={{ min: 1, step: 1 }}
                        compactStepper
                        disabled={neverPause}
                        value={String(lastTurns.current)}
                        onCommit={(draft) => {
                            const turns = parseCheckInTurns(draft);
                            if (turns === null) return String(lastTurns.current);
                            setCheckIn({ afterTurns: turns });
                            return String(turns);
                        }}
                    />
                </SettingAnchor>
                <Item
                    testID="settings-coordination-never-pause"
                    title={t('settingsCoordination.neverPause')}
                    subtitle={neverPause ? t('settingsCoordination.neverPauseWarning') : t('settingsCoordination.neverPauseDescription')}
                    subtitleLines={0}
                    showChevron={false}
                    rightElement={<Switch
                        accessibilityLabel={t('settingsCoordination.neverPause')}
                        value={neverPause}
                        onValueChange={(next) => setCheckIn(withNeverPause(next, lastTurns.current))}
                    />}
                />
                {neverPause ? null : (
                    <Item
                        testID="settings-coordination-check-in-preview"
                        title={t('settingsCoordination.checkInPreview')}
                        accessoryLayout="stacked"
                        showChevron={false}
                        rightElement={<ExchangeCheckInBannerPreview count={lastTurns.current} />}
                    />
                )}
            </ItemGroup>
        </SettingSection>
    );
}

const styles = StyleSheet.create((theme) => ({
    keepControls: { gap: theme.space.s12 },
}));
