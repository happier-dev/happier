import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { useCareAnswers } from './CheckCareFields';
import { CheckAgainLine, CheckAtLeastLine, checkLooksText, CheckLooksLine, CheckNoNumberLine, SettingLine } from './CheckSettings';
import { formatCheckNumber, readTypedLimit } from './checkFormat';
import { useCheckEdit, type WindowCheckRecord } from './useCheckEdit';
import { readCheckSource, suggestSecondLimit, type CheckPeriod, type CheckPreview, type CheckUnit } from './viewCheck';
import { CheckAsks } from './ViewCheckSheet';

type CheckTellsProps = Readonly<{
    record: WindowCheckRecord;
    artifactId: string;
    /** What the window calls the number, so that its usual words stay the usual ones. */
    name: string;
    lifetime: ServerAccountScopeLifetime | null;
    canApprove: boolean;
    unit: CheckUnit;
    /** What the number counts, as its source names it. */
    unitText: string | null;
    /** The computer that looks; null when the Home does. */
    looker: string | null;
    /** The numbers its kept looks found. */
    periods: readonly CheckPeriod[];
}>;

/** "When it tells you" on a check's own page: each row opens in place on the window's own fields and is saved the way the window saves. */
export function CheckTells(props: CheckTellsProps) {
    const { record } = props;
    const [openRow, setOpenRow] = React.useState<string | null>(null);
    const [saved, setSaved] = React.useState(false);
    const [undone, setUndone] = React.useState(0);
    // What the person began to change stands while they change it, whatever a later list read brings.
    const [begun, setBegun] = React.useState<WindowCheckRecord | null>(null);
    const shown = begun ?? record;
    const onChanged = React.useCallback((changed: boolean) => {
        setBegun(current => changed ? current ?? record : null);
        if (changed) setSaved(false);
    }, [record]);
    return <CheckTellsRows {...props} key={`${shown.set.revision}:${undone}`} record={shown} openRow={openRow} onOpenRow={setOpenRow} saved={saved} onChanged={onChanged}
        onSaved={() => { setOpenRow(null); setSaved(true); }} onUndo={() => { setOpenRow(null); setBegun(null); setUndone(count => count + 1); }} />;
}

function CheckTellsRows(props: CheckTellsProps & Readonly<{
    openRow: string | null;
    onOpenRow: (row: string | null) => void;
    saved: boolean;
    onChanged: (changed: boolean) => void;
    onSaved: () => void;
    onUndo: () => void;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { record, artifactId, unit, periods, onChanged } = props;
    const read = React.useMemo(() => ({ source: readCheckSource(record.set, artifactId), machineId: null, homeCanLook: false }), [record.set, artifactId]);
    const { side, limit, care, when, home, built, asks, locked, missing, changed, status, pending, save, onLimitChange, onCareChange, onWhenChange, notifyOnMissingUpdates, onNoNumberChange } = useCheckEdit({
        artifactId, name: props.name, record, lifetime: props.lifetime, accountLifetime: props.lifetime ?? undefined, read, periods: null, canApprove: props.canApprove });
    React.useEffect(() => { onChanged(changed); }, [changed, onChanged]);
    const preview = React.useMemo((): CheckPreview | null => periods.length === 0 ? null : { series: { periods: [...periods], provenance: { queryRef: { artifactId }, completeness: { complete: true } } },
        previewRange: { from: periods[0]!.period.from, to: periods.at(-1)!.period.to } }, [periods, artifactId]);
    const answers = useCareAnswers(preview, unit, side, limit, care);
    const line = (id: string) => ({ testID: `number-check.${id}`, flush: true, open: props.openRow === id, onOpenChange: (open: boolean) => props.onOpenRow(open ? id : null) });
    const typed = (text: string) => onLimitChange(readTypedLimit(text));
    const needsResave = record.looker === 'home' && record.rearm !== undefined && !props.saved;
    const said = status ?? (locked && (changed || props.openRow !== null || needsResave) ? t('viewChecks.homeNeedsApp')
        : needsResave ? t('workflows.bi.hostedResultNeedsRearm') : null);
    return <ItemGroup title={t('viewChecks.tells')} testID="number-check.tells">
        <SettingLine {...line('limit')} title={t('viewChecks.crosses', { side })} value={limit === null ? '…' : [formatCheckNumber(limit), props.unitText].filter(Boolean).join(' ')} held={limit === null}>
            <FieldValueItem testID="number-check.limit.row" fieldTestID="number-check.limit.field" title={props.unitText ?? t('viewChecks.limit')} accessoryLayout="inline" fieldStyle={styles.limit} kind="decimal" signed allowEmpty
                value={limit === null ? '' : String(limit)} error={limit === null ? missing : null} onDraftChange={typed} onCommit={typed} />
        </SettingLine>
        <Item testID="number-check.how-long" title={t('viewChecks.howLong')} showChevron={false} accessoryLayout="inline" accessoryMaxWidth="row"
            rightElement={<ValueFieldSelect testID="number-check.readings" label={t('viewChecks.howLong')} compact selectedId={String(care.readings)}
                items={answers.map(({ id, title, count }) => ({ id, title, ...(count === null ? {} : { subtitle: t('viewChecks.toldTimes', { count }) }) }))}
                onSelect={id => onCareChange({ ...care, readings: Number(id) })} />} />
        <CheckLooksLine {...line('looks')} when={when} home={home} looks={checkLooksText(when, home, props.looker)} onWhenChange={onWhenChange} tooOften={built?.ready === false && built.missing === 'too_often'}
            instead={null} enabled={null} onEnabledChange={() => {}} cost={null} />
        {unit !== 'reading' ? <Item testID="number-check.counted" mode="info" title={t('viewChecks.counted')} detail={t('viewChecks.countedValue', { unit })} /> : null}
        {care.atLeast !== null || record.value.care.atLeast !== null ? <CheckAtLeastLine {...line('at-least')} care={care} onCareChange={onCareChange} /> : null}
        <CheckAgainLine {...line('again')} care={care} onCareChange={onCareChange} side={side} limit={limit} unit={unit} secondStart={limit === null ? null : suggestSecondLimit(periods, side, limit)} />
        <CheckNoNumberLine testID="number-check.no-number" noNumber={notifyOnMissingUpdates} onNoNumberChange={onNoNumberChange} showDivider={false} />
        {changed || said ? <View testID="number-check.save" style={styles.save}>
            <View style={styles.words}>{said ? <Text testID="number-check.status" variant="meta" accessibilityLiveRegion="polite" style={status ? styles.wrong : styles.quiet}>{said}</Text>
                : asks ? <CheckAsks testID="number-check.asks" text={asks} /> : null}</View>
            {changed || needsResave ? <View style={styles.buttons}>
                {changed ? <RoundButton testID="number-check.cancel" size="small" display="secondary" title={t('common.cancel')}
                    disabled={pending !== null} onPress={props.onUndo} /> : null}
                <RoundButton testID="number-check.submit" size="small" title={t(asks ? 'viewChecks.approveSave' : 'common.save')} disabled={!built?.ready || locked || pending !== null}
                    accessibilityHint={missing ?? undefined} loading={pending === 'save'} onPress={() => { void save().then(done => { if (done) props.onSaved(); }); }} />
            </View> : null}
        </View> : props.saved ? <View style={styles.saved}>
            <Icon name="check" size={14} color={theme.colors.text.secondary} />
            <Text testID="number-check.saved" variant="meta" accessibilityLiveRegion="polite" style={styles.quiet}>{t('viewChecks.savedCounts')}</Text>
        </View> : null}
    </ItemGroup>;
}

const stylesheet = StyleSheet.create(theme => ({
    limit: { minWidth: 0, width: 84 },
    save: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s12, paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx, paddingTop: theme.space.s12 },
    words: { flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0 },
    buttons: { flexDirection: 'row', gap: theme.space.s8 },
    saved: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx, paddingTop: theme.space.s12 },
    quiet: { color: theme.colors.text.secondary },
    wrong: { color: theme.colors.state.danger.textForeground },
}));
