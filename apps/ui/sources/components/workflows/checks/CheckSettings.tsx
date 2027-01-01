import * as React from 'react';
import { View } from 'react-native';
import { HOSTED_DATA_VIEW_MIN_INTERVAL_MS } from '@happier-dev/protocol/automations/automationSchedule';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { FieldCardRowsContext } from '@/components/ui/lists/listPresentation';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Text } from '@/components/ui/text/Text';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { buildTriggerDefinition } from '@/components/workflows/triggers/sessionTriggerForm';
import { BesideSelect, ScheduleRows } from '@/components/workflows/triggers/TriggerPopover';
import { t } from '@/text';

import { formatCheckNumber, readTypedLimit, sayWithComputer } from './checkFormat';
import { isSecondLimitFurther, type CheckCare, type CheckSchedule, type CheckSide, type CheckUnit } from './viewCheck';

type CheckSettingsProps = Readonly<{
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
    /** It also tells when no number comes. */
    noNumber: boolean;
    onNoNumberChange: (noNumber: boolean) => void;
    /** Where a second limit starts; null while there is no first one to go further than. */
    secondStart: number | null;
    /** Null for a check that isn't saved yet. */
    enabled: boolean | null;
    onEnabledChange: (enabled: boolean) => void;
    /** What one look costs, for a View whose reading is paid for. */
    cost: React.ReactNode;
}>;

/** What few people change: when it looks, how much has to be counted, and when it tells again. Each row says its answer and opens on it. */
export function CheckSettings(props: CheckSettingsProps) {
    return <View style={stylesheet.part}>
        <Text variant="heading" accessibilityRole="header" aria-level={2}>{t('viewChecks.settings')}</Text>
        <ItemGroup header="none">
            <CheckLooksLine {...props} />
            {props.counted || props.care.atLeast !== null ? <CheckAtLeastLine {...props} /> : null}
            <CheckAgainLine {...props} />
            <CheckNoNumberLine {...props} />
        </ItemGroup>
    </View>;
}

/** "Every day at 8:00 AM UTC · your Home looks". Who looks goes to the next line as a whole. */
export function checkLooksText(when: CheckSchedule, home: boolean, computer: string | null): string | null {
    const trigger = buildTriggerDefinition({ when, enabled: true, sessionId: null });
    const schedule = trigger?.kind === 'schedule' ? trigger.schedule : null;
    return sayWithComputer(computer ?? '', name => joinHappierFacts(schedule ? [
        // A time stays in one piece: "9:00 AM UTC" never breaks inside.
        formatTriggerSummary({ kind: 'schedule', schedule }).replace(/(\d) /gu, '$1\u00a0'), ...(home && when.everyMs === undefined ? [when.timezone] : [])].join('\u00a0') : null,
        home ? t('viewChecks.homeLooks').replaceAll(' ', '\u00a0') : name ? t('viewChecks.computerLooks', { computer: name }) : null));
}

type LineProps = Partial<Pick<React.ComponentProps<typeof SettingLine>, 'testID' | 'open' | 'onOpenChange' | 'showDivider' | 'flush'>>;

/** Whether it looks at all. */
export function CheckOnLine({ enabled, onEnabledChange }: Readonly<{ enabled: boolean; onEnabledChange: (enabled: boolean) => void }>) {
    return <Item testID="view-check.on" title={t(enabled ? 'viewChecks.on' : 'viewChecks.paused')} showChevron={false}
        rightElement={<Switch testID="view-check.on.switch" value={enabled} onValueChange={onEnabledChange} />} />;
}

/** When it looks, and who does. */
export function CheckLooksLine(props: LineProps & Pick<CheckSettingsProps, 'when' | 'looks' | 'onWhenChange' | 'home' | 'tooOften' | 'instead' | 'enabled' | 'onEnabledChange' | 'cost'>
    & Readonly<{ /** The choice between several computers. */ who?: React.ReactNode }>) {
    const styles = stylesheet;
    return <SettingLine testID={props.testID ?? 'view-check.when'} open={props.open} onOpenChange={props.onOpenChange} showDivider={props.showDivider} flush={props.flush} title={t('viewChecks.looks')} value={props.enabled === false ? joinHappierFacts(t('viewChecks.paused'), props.looks) : props.looks} held={props.tooOften}>
        {props.enabled === null ? null : <CheckOnLine enabled={props.enabled} onEnabledChange={props.onEnabledChange} />}
        <ScheduleRows testID="view-check.schedule" when={props.when} recurringOnly recurringTimezoneFixed={props.home}
            onChange={next => { if (next.kind === 'schedule') props.onWhenChange(next); }} />
        {props.tooOften ? <Text testID="view-check.too-often" variant="meta" accessibilityLiveRegion="polite" style={[styles.wrong, props.flush ? styles.edge : null]}>
            {t('viewChecks.homeLeast', { minutes: HOSTED_DATA_VIEW_MIN_INTERVAL_MS / 60_000 })}</Text> : null}
        {props.instead ? <BesideSelect testID="view-check.who" title={t('viewChecks.whoLooks')} selectedId={props.home ? 'home' : 'computer'}
            items={[{ id: 'home', title: t('viewChecks.yourHome'), subtitle: t('viewChecks.homeEven') },
                { id: 'computer', title: props.instead.computer, subtitle: t('viewChecks.computerWhile') }]}
            onSelect={id => props.instead?.onChange(id === 'home')} /> : null}
        {props.who}
        {/* Its row brings its own list, which would hang out over the fields. */}
        {props.cost ? <View style={styles.cost}>{props.cost}</View> : null}
    </SettingLine>;
}

/** How much has to be counted behind a number. */
export function CheckAtLeastLine(props: LineProps & Pick<CheckSettingsProps, 'care' | 'onCareChange'>) {
    const { care, onCareChange } = props;
    return <SettingLine testID={props.testID ?? 'view-check.at-least'} open={props.open} onOpenChange={props.onOpenChange} showDivider={props.showDivider} flush={props.flush} title={t('viewChecks.atLeast')}
        value={care.atLeast === null ? t('viewChecks.noLeast') : formatCheckNumber(care.atLeast)}>
        <FieldValueItem testID="view-check.at-least.row" fieldTestID="view-check.at-least.field" title={t('viewChecks.atLeast')}
            subtitle={t('viewChecks.atLeastLine')} accessoryLayout="stacked" kind="integer" allowEmpty placeholder={t('viewChecks.noLeast')}
            value={care.atLeast === null ? '' : String(care.atLeast)}
            // A count of nothing asks for nothing.
            onCommit={text => onCareChange({ ...care, atLeast: readTypedLimit(text) || null })} />
    </SettingLine>;
}

/** When it tells again. What has to be put right stays in sight. */
export function CheckAgainLine(props: LineProps & Pick<CheckSettingsProps, 'care' | 'onCareChange' | 'side' | 'limit' | 'unit' | 'secondStart'>) {
    const styles = stylesheet;
    const { care, onCareChange, side, limit } = props;
    const second = care.secondLimit;
    const secondTooClose = limit !== null && second !== null && !isSecondLimitFurther(side, limit, second);
    return <SettingLine testID={props.testID ?? 'view-check.again'} open={props.open} onOpenChange={props.onOpenChange} showDivider={props.showDivider} flush={props.flush} title={t('viewChecks.again')} value={t('viewChecks.againValue', { worse: second !== null })} held={secondTooClose}>
        <Text variant="meta" style={[styles.quiet, props.flush ? styles.edge : null]}>{t('viewChecks.againTold')}</Text>
        <Item testID="view-check.worse" title={t('viewChecks.alsoWorse')} showChevron={false} disabled={props.secondStart === null}
            rightElement={<Switch testID="view-check.worse.switch" value={second !== null} disabled={props.secondStart === null}
                onValueChange={on => onCareChange({ ...care, secondLimit: on ? props.secondStart : null })} />} />
        {second === null || limit === null ? null : <>
            <FieldValueItem testID="view-check.second" fieldTestID="view-check.second.field" title={t('viewChecks.limitSide', { side })}
                error={secondTooClose ? t('viewChecks.secondLimitCloser') : null} value={String(second)} kind="decimal" signed allowEmpty
                onCommit={text => onCareChange({ ...care, secondLimit: readTypedLimit(text) })} />
            <Text variant="meta" style={[styles.quiet, props.flush ? styles.edge : null]}>{t('viewChecks.worseLine', { side, limit: formatCheckNumber(second), unit: props.unit,
                row: care.readings > 1 ? t('viewChecks.rowWords', { count: care.readings, unit: props.unit }) : null })}</Text>
        </>}
    </SettingLine>;
}

/** A number that doesn't come is news of its own, which only some people want. */
export function CheckNoNumberLine(props: Pick<LineProps, 'testID' | 'showDivider'> & Pick<CheckSettingsProps, 'noNumber' | 'onNoNumberChange'>) {
    const testID = props.testID ?? 'view-check.no-number';
    return <Item testID={testID} title={t('viewChecks.noNumber')} subtitle={t('viewChecks.noNumberLine')} showChevron={false} showDivider={props.showDivider}
        rightElement={<Switch testID={`${testID}.switch`} value={props.noNumber} onValueChange={props.onNoNumberChange} />} />;
}

/** One answer in a row that opens on its fields. It keeps for itself whether it is open unless its page says so. */
export function SettingLine(props: Readonly<{ testID: string; title: string; value: string | null; held?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void; showDivider?: boolean; /** On a page its fields stand on the row's own edges; in a window they step in. */ flush?: boolean; children: React.ReactNode }>) {
    const { theme } = useUnistyles();
    const [chosen, setOpen] = React.useState(false);
    const open = (props.open ?? chosen) || props.held === true;
    return <ExpandableItem expanded={open} onExpandedChange={props.onOpenChange ?? setOpen} showDivider={props.showDivider}
        header={({ headerProps }) => <Item {...headerProps} testID={props.testID} title={props.title} detail={props.value ?? undefined} wrapDetail accessoryMaxWidth="beside-title"
            // It opens beneath itself: a caret pointing onward would promise another page.
            showChevron={false} rightElementPassive rightElement={<Icon name={open ? 'caret-up' : 'caret-down'} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}
            accessibilityExpanded={open} />}>
        <FieldCardRowsContext.Provider value><View style={[stylesheet.open, props.flush ? stylesheet.flush : null]}>{props.children}</View></FieldCardRowsContext.Provider>
    </ExpandableItem>;
}

const stylesheet = StyleSheet.create(theme => ({
    part: { gap: theme.space.s4 },
    cost: { paddingHorizontal: theme.space.s16 },
    open: { gap: theme.space.s12, paddingTop: theme.space.s8, paddingHorizontal: theme.space.s16, paddingBottom: theme.space.s16 },
    // On a page the rows carry its edge themselves; a line of words between them takes the same.
    flush: { paddingHorizontal: 0 },
    edge: { paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx },
    quiet: { color: theme.colors.text.secondary },
    wrong: { color: theme.colors.state.danger.textForeground },
}));
