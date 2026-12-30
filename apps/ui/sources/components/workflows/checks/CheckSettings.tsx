import * as React from 'react';
import { View } from 'react-native';
import { HOSTED_DATA_VIEW_MIN_INTERVAL_MS } from '@happier-dev/protocol/automations/automationSchedule';
import { StyleSheet } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { Switch } from '@/components/ui/forms/Switch';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { FieldCardRowsContext } from '@/components/ui/lists/listPresentation';
import { Text } from '@/components/ui/text/Text';
import { BesideSelect, ScheduleRows } from '@/components/workflows/triggers/TriggerPopover';
import { t } from '@/text';

import { formatCheckNumber, readTypedLimit } from './checkFormat';
import { isSecondLimitFurther, type CheckCare, type CheckSchedule, type CheckSide, type CheckUnit } from './viewCheck';

/** What few people change: when it looks, how much has to be counted, and when it tells again. Each row says its answer and opens on it. */
export function CheckSettings(props: Readonly<{
    when: CheckSchedule;
    looks: string | null;
    onWhenChange: (when: CheckSchedule) => void;
    /** The Home keeps its times in UTC and doesn't look as often as a computer can. */
    home: boolean;
    tooOften: boolean;
    /** The computer that can look instead of the Home; null where there is nothing to choose. */
    instead: Readonly<{ computer: string; onChange: (home: boolean) => void }> | null;
    care: CheckCare;
    onCareChange: (care: CheckCare) => void;
    /** The View says how much stands behind each number. */
    counted: boolean;
    side: CheckSide;
    limit: number | null;
    unit: CheckUnit;
    /** Where a second limit starts; null while there is no first one to go further than. */
    secondStart: number | null;
    /** Null for a check that isn't saved yet. */
    enabled: boolean | null;
    onEnabledChange: (enabled: boolean) => void;
    /** What one look costs, for a View whose reading is paid for. */
    cost: React.ReactNode;
}>) {
    const styles = stylesheet;
    const { care, onCareChange, side, limit } = props;
    const second = care.secondLimit;
    const secondTooClose = limit !== null && second !== null && !isSecondLimitFurther(side, limit, second);
    return <View style={styles.part}>
        <Text variant="heading" accessibilityRole="header" aria-level={2}>{t('viewChecks.settings')}</Text>
        <ItemGroup header="none">
            <SettingLine testID="view-check.when" title={t('viewChecks.looks')} value={props.enabled === false ? joinHappierFacts(t('viewChecks.paused'), props.looks) : props.looks} held={props.tooOften}>
                {props.enabled === null ? null : <Item testID="view-check.on" title={t(props.enabled ? 'viewChecks.on' : 'viewChecks.paused')} showChevron={false}
                    rightElement={<Switch testID="view-check.on.switch" value={props.enabled} onValueChange={props.onEnabledChange} />} />}
                <ScheduleRows testID="view-check.schedule" when={props.when} recurringOnly recurringTimezoneFixed={props.home}
                    onChange={next => { if (next.kind === 'schedule') props.onWhenChange(next); }} />
                {props.tooOften ? <Text testID="view-check.too-often" variant="meta" accessibilityLiveRegion="polite" style={styles.wrong}>
                    {t('viewChecks.homeLeast', { minutes: HOSTED_DATA_VIEW_MIN_INTERVAL_MS / 60_000 })}</Text> : null}
                {props.instead ? <BesideSelect testID="view-check.who" title={t('viewChecks.whoLooks')} selectedId={props.home ? 'home' : 'computer'}
                    items={[{ id: 'home', title: t('viewChecks.yourHome'), subtitle: t('viewChecks.homeEven') },
                        { id: 'computer', title: props.instead.computer, subtitle: t('viewChecks.computerWhile') }]}
                    onSelect={id => props.instead?.onChange(id === 'home')} /> : null}
                {/* Its row brings its own list, which would hang out over the fields. */}
                {props.cost ? <View style={styles.cost}>{props.cost}</View> : null}
            </SettingLine>
            {props.counted || care.atLeast !== null ? <SettingLine testID="view-check.at-least" title={t('viewChecks.atLeast')}
                value={care.atLeast === null ? t('viewChecks.noLeast') : formatCheckNumber(care.atLeast)}>
                <FieldValueItem testID="view-check.at-least.row" fieldTestID="view-check.at-least.field" title={t('viewChecks.atLeast')}
                    subtitle={t('viewChecks.atLeastLine')} accessoryLayout="stacked" kind="integer" allowEmpty placeholder={t('viewChecks.noLeast')}
                    value={care.atLeast === null ? '' : String(care.atLeast)}
                    // A count of nothing asks for nothing.
                    onCommit={text => onCareChange({ ...care, atLeast: readTypedLimit(text) || null })} />
            </SettingLine> : null}
            {/* What has to be put right stays in sight. */}
            <SettingLine testID="view-check.again" title={t('viewChecks.again')} value={t('viewChecks.againValue', { worse: second !== null })} held={secondTooClose}>
                <Text variant="meta" style={styles.quiet}>{t('viewChecks.againTold')}</Text>
                <Item testID="view-check.worse" title={t('viewChecks.alsoWorse')} showChevron={false} disabled={props.secondStart === null}
                    rightElement={<Switch testID="view-check.worse.switch" value={second !== null} disabled={props.secondStart === null}
                        onValueChange={on => onCareChange({ ...care, secondLimit: on ? props.secondStart : null })} />} />
                {second === null || limit === null ? null : <>
                    <FieldValueItem testID="view-check.second" fieldTestID="view-check.second.field" title={t('viewChecks.limitSide', { side })}
                        error={secondTooClose ? t('viewChecks.secondLimitCloser') : null} value={String(second)} kind="decimal" signed allowEmpty
                        onCommit={text => onCareChange({ ...care, secondLimit: readTypedLimit(text) })} />
                    <Text variant="meta" style={styles.quiet}>{t('viewChecks.worseLine', { side, limit: formatCheckNumber(second), unit: props.unit,
                        row: care.readings > 1 ? t('viewChecks.rowWords', { count: care.readings, unit: props.unit }) : null })}</Text>
                </>}
            </SettingLine>
        </ItemGroup>
    </View>;
}

function SettingLine(props: Readonly<{ testID: string; title: string; value: string | null; held?: boolean; showDivider?: boolean; children: React.ReactNode }>) {
    const [chosen, setOpen] = React.useState(false);
    const open = chosen || props.held === true;
    return <ExpandableItem expanded={open} onExpandedChange={setOpen} showDivider={props.showDivider}
        header={({ headerProps }) => <Item {...headerProps} testID={props.testID} title={props.title} detail={props.value ?? undefined} wrapDetail
            accessibilityExpanded={open} />}>
        <FieldCardRowsContext.Provider value><View style={stylesheet.open}>{props.children}</View></FieldCardRowsContext.Provider>
    </ExpandableItem>;
}

const stylesheet = StyleSheet.create(theme => ({
    part: { gap: theme.space.s4 },
    cost: { paddingHorizontal: theme.space.s16 },
    open: { gap: theme.space.s12, paddingTop: theme.space.s8, paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s16 },
    quiet: { color: theme.colors.text.secondary },
    wrong: { color: theme.colors.state.danger.textForeground },
}));
