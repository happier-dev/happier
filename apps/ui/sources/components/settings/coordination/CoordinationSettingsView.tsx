import * as React from 'react';
import { ExchangeCheckInBannerPreview } from '@/components/sessions/pending/ExchangeCheckInBanner';
import { View, type ScrollView } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { COORDINATOR_KEEP_VALUES, resolveCoordinatorKeepDefault } from '@happier-dev/protocol/account/settings/accountSettings';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { showOnlyCoordinatorsInSessionList } from '@/components/sessions/shell/search/useSessionListViewFilters';
import { autonomousCheckInWords, coordinatorKeepWords } from '@/components/settings/levels/coordinationWords';
import { LeveledSettingPlaceLinks } from '@/components/settings/levels/LeveledSettingPlaceLinks';
import { WorkSettingRow } from '@/components/settings/levels/WorkSettingRow';
import { SettingAnchor, SettingSection } from '@/components/settings/shell/SettingRow';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { FieldCountStepper } from '@/components/ui/forms/FieldValueItem';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { t, type TranslationKeyNoParams } from '@/text';

import { parseCheckInTurns, withNeverPause } from './coordinationCheckIn';
import { COORDINATION_SETTINGS } from './coordinationSettings';
import { CoordinationFollowPreferences } from './CoordinationFollowPreferences';
import { CoordinatorKeepListPreview } from './CoordinatorKeepPreviews';

const SETTINGS = COORDINATION_SETTINGS.settings;
const DEFAULT_CHECK_IN_TURNS = settingsDefaults.coordinationAutonomousCheckIn.afterTurns ?? 1;
/** The row's title already says "Pause after". */
const CHECK_IN_WORDS = { ...autonomousCheckInWords, field: autonomousCheckInWords.short };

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
            <CheckInGroup popoverBoundaryRef={popoverBoundaryRef} />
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
                {/* Its place in Search is Sessions > Provider limits. */}
                <WorkSettingRow id="usageLimitRecoveryPreference" testID="settings-coordination-account-limit" place={ME} popoverBoundaryRef={props.popoverBoundaryRef} />
                <SettingAnchor setting={SETTINGS.workAtOnce}>
                    <WorkSettingRow id="coordinationWorkAtOnce" testID="settings-coordination-work-at-once" place={ME} popoverBoundaryRef={props.popoverBoundaryRef} />
                </SettingAnchor>
                <SettingAnchor setting={SETTINGS.sessionMessageCollect}>
                    <WorkSettingRow id="sessionMessageCollect" testID="settings-coordination-collect-messages" place={ME} popoverBoundaryRef={props.popoverBoundaryRef} />
                </SettingAnchor>
                <SettingAnchor setting={SETTINGS.automaticFixRounds}>
                    <WorkSettingRow id="automaticFixRounds" testID="settings-coordination-fix-rounds" place={ME} popoverBoundaryRef={props.popoverBoundaryRef} />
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
    return (
        <SettingSection section={COORDINATION_SETTINGS.sectionRefs.newCoordinatorDefaults}>
            <ItemGroup
                title={t(SETTINGS.newCoordinatorRole.sectionTitleKey ?? 'settingsCoordination.newCoordinatorDefaults')}
                description={t('settingsCoordination.newCoordinatorsDescription')}
            >
                <SettingAnchor setting={SETTINGS.newCoordinatorRole}>
                    <WorkSettingRow id="coordinationCoordinatorRoleId" testID="settings-coordination-role" place={ME} popoverBoundaryRef={props.popoverBoundaryRef} />
                </SettingAnchor>
                <SettingAnchor setting={SETTINGS.newCoordinatorKeep}>
                    <WorkSettingRow id="coordinationCoordinatorKeep" testID="settings-coordination-keep" place={ME} popoverBoundaryRef={props.popoverBoundaryRef}
                        own={{ control: (keep, choose) => ({ below: true, node: <View style={styles.keepControls}>
                            <SelectionTiles
                                variant="visual"
                                tileSizing="fill"
                                accessibilityLabel={t(SETTINGS.newCoordinatorKeep.titleKey)}
                                testIdPrefix="settings-coordination-keep"
                                value={resolveCoordinatorKeepDefault(keep)}
                                onChange={next => { if (next) choose(next); }}
                                options={COORDINATOR_KEEP_VALUES.map(value => ({
                                    id: value,
                                    title: coordinatorKeepWords.field(value),
                                    preview: <CoordinatorKeepListPreview pinned={value === 'list_pin'} />,
                                }))}
                            />
                        </View> }) }} />
                </SettingAnchor>
                <SettingAnchor setting={SETTINGS.suggestProjectRule}>
                    <WorkSettingRow id="coordinationCoordinatorSuggestProjectRule" testID="settings-coordination-suggest-project-rule" place={ME} popoverBoundaryRef={props.popoverBoundaryRef}
                        own={onOffSwitch(SETTINGS.suggestProjectRule.titleKey)} />
                </SettingAnchor>
                <SettingAnchor setting={SETTINGS.suggestHomeRule}>
                    <WorkSettingRow id="coordinationCoordinatorSuggestHomeRule" testID="settings-coordination-suggest-home-rule" place={ME} popoverBoundaryRef={props.popoverBoundaryRef}
                        own={onOffSwitch(SETTINGS.suggestHomeRule.titleKey)} />
                </SettingAnchor>
                <SettingAnchor setting={SETTINGS.newCoordinatorAnswersWorkerQuestions}>
                    <WorkSettingRow id="coordinationCoordinatorAnswersWorkerQuestions" testID="settings-coordination-answers-worker-questions" place={ME} popoverBoundaryRef={props.popoverBoundaryRef}
                        own={onOffSwitch(SETTINGS.newCoordinatorAnswersWorkerQuestions.titleKey)} />
                </SettingAnchor>
            </ItemGroup>
        </SettingSection>
    );
}

function CheckInGroup(props: Readonly<{ popoverBoundaryRef: React.RefObject<ScrollView | null> }>) {
    // Never pause keeps no count; turning it off brings back the one shown, so the stepper never goes blank.
    const lastTurns = React.useRef(DEFAULT_CHECK_IN_TURNS);
    return (
        <SettingSection section={COORDINATION_SETTINGS.sectionRefs.checkIn}>
            <ItemGroup title={t('settingsCoordination.checkInTitle')} description={t('settingsCoordination.checkInDescription')}>
                <SettingAnchor setting={SETTINGS.autonomousCheckIn}>
                    <WorkSettingRow id="coordinationAutonomousCheckIn" testID="settings-coordination-pause-after" place={ME} popoverBoundaryRef={props.popoverBoundaryRef} own={{
                        title: 'settingsCoordination.pauseAfter',
                        description: 'settingsCoordination.pauseAfterDescription',
                        words: CHECK_IN_WORDS,
                        control: ({ afterTurns }, choose) => {
                            if (afterTurns !== null) lastTurns.current = afterTurns;
                            const neverPause = afterTurns === null;
                            const subtitle = t(neverPause ? 'settingsCoordination.pauseAfterOff' : 'settingsCoordination.pauseAfterDescription');
                            return { subtitle, resting: neverPause, node: <FieldCountStepper
                                testID="settings-coordination-pause-after-input" title={t('settingsCoordination.pauseAfter')} description={subtitle}
                                stepper={{ min: 1, step: 1 }} disabled={neverPause} value={String(lastTurns.current)}
                                onCommit={draft => {
                                    const turns = parseCheckInTurns(draft);
                                    if (turns === null) return String(lastTurns.current);
                                    choose({ afterTurns: turns });
                                    return String(turns);
                                }} /> };
                        },
                        after: ({ afterTurns }, choose) => [
                            choose ? <Item
                                key="never"
                                testID="settings-coordination-never-pause"
                                title={t('settingsCoordination.neverPause')}
                                subtitle={t(afterTurns === null ? 'settingsCoordination.neverPauseWarning' : 'settingsCoordination.neverPauseDescription')}
                                subtitleLines={0}
                                showChevron={false}
                                rightElement={<Switch accessibilityLabel={t('settingsCoordination.neverPause')} value={afterTurns === null}
                                    onValueChange={next => choose(withNeverPause(next, lastTurns.current))} />}
                            /> : null,
                            afterTurns === null ? null : <Item
                                key="preview"
                                testID="settings-coordination-check-in-preview"
                                title={t('settingsCoordination.checkInPreview')}
                                accessoryLayout="stacked"
                                showChevron={false}
                                rightElement={<ExchangeCheckInBannerPreview count={afterTurns} />}
                            />,
                        ],
                    }} />
                </SettingAnchor>
            </ItemGroup>
        </SettingSection>
    );
}

/** A switch for a setting that is on or off, in the shared row. */
const onOffSwitch = (titleKey: TranslationKeyNoParams) => ({
    control: (value: boolean, choose: (value: boolean) => void) => ({
        node: <Switch accessibilityLabel={t(titleKey)} value={value} onValueChange={choose} />,
    }),
});

const styles = StyleSheet.create((theme) => ({
    keepControls: { gap: theme.space.s12 },
}));
