import * as React from 'react';
import { View, type ScrollView } from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HappierMaterialPlaneTransfer, HappierPageRowFieldLayoutContext, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { LeveledSettingIdV1, LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { FIELD_BOX_METRICS, resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { buildActionRowAccessibilityLabel } from '@/components/ui/lists/actionRowAccessibility';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { LeveledSettingState } from '@/hooks/settings/useLeveledSetting';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import { LeveledSettingPlacesContext } from './leveledSettingPlaces';
import { LeveledSettingFan, LeveledSettingSheets, type LeveledSettingSheet } from './LeveledSettingSheets';
import {
    describeLeveledSettingPlace, describeLeveledSettingReturn, describeLeveledSettingSource, describeWhyLeveledSettingCounts,
    isOwnLeveledSettingSource,
    type LeveledSettingWords,
} from './leveledSettingWords';

const BACK = 'back';

/**
 * One work setting on one page: its field, one quiet line with whose value counts, and the sheets behind that line.
 * `shared` is a page that sets a value for everybody (the shared Project, a Team): it shows only what stands there.
 */
export function LeveledSettingRow<Id extends LeveledSettingIdV1>(props: Readonly<{
    testID: string; title: string; subtitle: string; shared?: boolean;
    /** What the page calls its Project; the read names only a shared one. */
    projectName?: string;
    state: LeveledSettingState<Id>;
    options: readonly Readonly<{ id: string; value: LeveledSettingValueV1<Id> }>[];
    words: LeveledSettingWords<LeveledSettingValueV1<Id>>;
    /** The first line of the menu where a page lists only what somebody added, like a Preset. */
    takeOutTitle?: string;
    popoverBoundaryRef?: React.RefObject<ScrollView | null>;
}>) {
    const { theme } = useUnistyles();
    const places = React.useContext(LeveledSettingPlacesContext);
    const boxRef = React.useRef<View>(null);
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [whyOpen, setWhyOpen] = React.useState(false);
    const [bindingOpen, setBindingOpen] = React.useState(false);
    const { state, words, testID, shared = false } = props;
    if (state.status !== 'ready') return <Item testID={testID} title={props.title} subtitle={props.subtitle} subtitleLines={0}
        detail={state.status === 'loading' ? t('common.loading') : t('common.unavailable')} mode="info" showChevron={false} />;

    type Candidate = LeveledSettingState<Id>['candidates'][number];
    const { counts, next, own } = state;
    const names = { ...state.names, projectName: state.names.projectName ?? props.projectName };
    const shown = shared ? own.state === 'chosen' ? own.value : undefined
        : counts.status === 'available' ? counts.value : undefined;
    const unreadable = shared ? own.state === 'unreadable' : counts.status !== 'available';
    const detail = shown !== undefined ? words.field(shown) : unreadable ? t('leveledSettings.source.unreadable') : t('leveledSettings.notSet');
    const chosen = own.state === 'chosen' ? own.value : undefined;
    const optionId = (value: LeveledSettingValueV1<Id> | undefined) => value === undefined ? undefined
        : props.options.find(option => words.short(option.value) === words.short(value))?.id;
    const nextWords = next.status === 'available' ? words.short(next.value) : null;
    const backTitle = props.takeOutTitle ?? (shared ? t('leveledSettings.notSet')
        : nextWords ? describeLeveledSettingReturn(next.source, nextWords, names) : t('leveledSettings.notSet'));
    // A value from another release or an Action still shows as the chosen line, though the menu doesn't offer it.
    const extra = chosen !== undefined && optionId(chosen) === undefined ? [{ id: 'own', value: chosen }] : [];
    const options = [...props.options, ...extra];
    const items: DropdownMenuItem[] = [
        ...(own.state === 'unset' ? [] : [{ id: BACK, title: backTitle, ...(shared && !props.takeOutTitle ? { subtitle: t('leveledSettings.everybodyKeepsTheirs') } : {}) }]),
        ...options.map(option => ({ id: option.id, title: words.field(option.value) })),
    ];
    const editable = state.canEdit;
    const { binding } = state;
    const source = shared ? null : unreadable ? t('leveledSettings.source.unreadable') : describeLeveledSettingSource(counts, names);
    const said = (candidate: Candidate) => 'value' in candidate ? words.short(candidate.value) : null;
    const chose = (source: Candidate['source']) => state.candidates.find(candidate => candidate.source === source);
    const inProject = chose('personal-project');
    const everywhere = chose('member');
    // The same choice of yours twice is one sheet, and so are Groups that agree.
    const ownTwice = !!inProject && !!everywhere && said(inProject) !== null && said(inProject) === said(everywhere);
    const groups = state.candidates.filter(candidate => candidate.source === 'group');
    const apart = counts.groupConflict ? groups : [];
    const beaten = state.candidates.filter(candidate => candidate.source !== counts.source
        && !(candidate.source === 'group' && (counts.groupConflict || candidate !== groups[0]))
        && !(candidate.source === 'member' && ownTwice)
        && !(candidate.source === 'default' && shown !== undefined && said(candidate) === words.short(shown)));
    const sheet = (source: Candidate['source'], value: LeveledSettingValueV1<Id> | undefined, key: string): LeveledSettingSheet => ({
        // Your own choice is the same sheet wherever you made it, unless there are two.
        key: source === 'personal-project' && (!everywhere || ownTwice) ? 'member' : key, source, place: describeLeveledSettingPlace(source, names),
        value: value === undefined ? null : words.short(value), figure: value === undefined ? null : words.figure?.(value) ?? null,
    });
    const lying = (candidate: Candidate, key: string = candidate.source) => sheet(candidate.source, 'value' in candidate ? candidate.value : undefined, key);
    const mine = beaten.find(candidate => isOwnLeveledSettingSource(candidate.source));
    const mineValue = mine && 'value' in mine ? mine.value : undefined;
    const select = (id: string) => {
        setMenuOpen(false);
        if (id === BACK) { state.reset(); return; }
        const option = options.find(candidate => candidate.id === id);
        if (option) state.choose(option.value);
    };

    const waitsWithout = next.status === 'available' && next.source === 'default' ? words.waits?.(next.value) ?? null : null;
    // The shared part of this page or the Team's page, for whoever may change something there.
    const openShared = !shared && !counts.lock && counts.source === 'project' ? places.openShared : undefined;
    const openTeam = !shared && counts.lock && counts.source === 'team' ? places.openTeam : undefined;
    const lines = <>
        {!binding ? null : editable ? <DropdownMenu
            open={bindingOpen} onOpenChange={setBindingOpen} variant="selectable" search={false} rowKind="item"
            popoverBoundaryRef={props.popoverBoundaryRef} popoverAccessibilityLabel={props.title} selectedId={binding.fixed ? 'fixed' : 'members'}
            items={[
                { id: 'members', icon: <Icon name="users" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />, testID: `${testID}.binding:members`, title: t('leveledSettings.binding.members'), subtitle: t('leveledSettings.binding.membersHint'), checked: !binding.fixed },
                { id: 'fixed', icon: <Icon name="lock" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />, testID: `${testID}.binding:fixed`, title: t('leveledSettings.binding.fixed'), subtitle: t('leveledSettings.binding.fixedHint'), checked: binding.fixed },
            ]}
            trigger={({ open, toggle }) => <UnderLine testID={`${testID}.binding`} open={open} disabled={state.saving} onPress={toggle}
                mark={binding.fixed ? 'lock' : undefined} text={t(binding.fixed ? 'leveledSettings.binding.fixed' : 'leveledSettings.binding.members')} />}
            onSelect={chosenId => { setBindingOpen(false); void binding.setFixed(chosenId === 'fixed'); }} />
            : binding.fixed ? <UnderLine testID={`${testID}.binding`} mark="lock" text={t('leveledSettings.binding.fixed')} /> : null}
        {source ? <UnderLine testID={`${testID}.source`} open={whyOpen} accessibilityLabel={t('leveledSettings.source.seeWhy', { value: source })}
            onPress={() => setWhyOpen(open => !open)} mark={counts.lock ? 'lock' : unreadable ? 'key' : beaten.length + apart.length} text={source} /> : null}
    </>;
    const fan = source && whyOpen ? <LeveledSettingFan testID={`${testID}.why`}>
        <LeveledSettingSheets testID={`${testID}.sheets`} locked={!!counts.lock} front={sheet(counts.source, shown, counts.source)}
            behind={beaten.map(candidate => lying(candidate))} apart={apart.map((candidate, index) => lying(candidate, `group-${index}`))} />
        <View style={styles.answer}>
            <Text variant="label" style={styles.sentence}>{describeWhyLeveledSettingCounts({
                counts, names, value: shown === undefined ? null : words.short(shown), sources: beaten.map(candidate => candidate.source),
                waitsWithout, apart: apart.length,
            })}</Text>
            {/* Buttons keep their white fill on a page with a cover too, as the field and the sheet in front do. */}
            {editable || openTeam ? <HappierMaterialPlaneTransfer plane={null}><View style={styles.actions}>
                {!editable ? null : own.state !== 'unset' ? <RoundButton testID={`${testID}.back`} size="small" display="secondary" title={backTitle} disabled={state.saving} onPress={state.reset} />
                    : mineValue !== undefined ? <RoundButton testID={`${testID}.useMine`} size="small" display="secondary" disabled={state.saving}
                        title={describeLeveledSettingReturn('member', words.short(mineValue), names)} onPress={() => state.choose(mineValue)} />
                        : <RoundButton testID={`${testID}.chooseMine`} size="small" display="secondary" title={t('leveledSettings.chooseMine')} onPress={() => setMenuOpen(true)} />}
                {openShared ? <RoundButton testID={`${testID}.openShared`} size="small" display="ghost" title={t('leveledSettings.changeForEverybody')} onPress={openShared} /> : null}
                {openTeam ? <RoundButton testID={`${testID}.openTeam`} size="small" display="secondary" title={t('leveledSettings.changeForTeam')} onPress={openTeam} /> : null}
            </View></HappierMaterialPlaneTransfer> : null}
        </View>
    </LeveledSettingFan> : null;
    const below = !fan && !state.failure ? undefined : <>
        {fan}
        {state.failure ? <SurfaceStateCard testID={`${testID}.failure`} kind="error" size="line"
            title={resolveActionExecutionErrorMessage(state.failure, t('common.saveError'), { closedCodesOnly: true })}
            action={{ label: t('common.retry'), onPress: state.retry }} /> : null}
    </>;
    const selectedId = (shared ? optionId(chosen) : optionId(shown)) ?? extra[0]?.id ?? null;

    return <Item testID={editable ? undefined : testID} title={props.title} subtitle={props.subtitle} subtitleLines={0} mode="info" showChevron={false}
        contentAlign="start" accessoryLayout="adaptive" fieldAccessory bottomElement={below} bottomElementOutsidePressable
        rightElement={<FieldColumn>
            {editable ? <DropdownMenu
                open={menuOpen} onOpenChange={setMenuOpen} variant="selectable" search={false} matchTriggerWidth connectToTrigger rowKind="item"
                popoverBoundaryRef={props.popoverBoundaryRef} fieldAnchorRef={boxRef} popoverAccessibilityLabel={props.title}
                separateCategories selectedId={selectedId}
                // The way back stands apart from the values.
                items={items.map(item => ({ ...item, testID: `${testID}:${item.id}`, category: item.id === BACK ? BACK : 'values', checked: item.id === selectedId }))}
                trigger={({ open, toggle }) => <HappierPressable testID={testID} accessibilityRole="button" expanded={open} disabled={state.saving} onPress={toggle}
                    accessibilityLabel={buildActionRowAccessibilityLabel([props.title, props.subtitle, detail])} style={styles.field}>
                    {pressable => renderDropdownItemTriggerRightElement({
                        detail, open, detailColor: theme.colors.text.primary, chevronColor: theme.colors.text.secondary, boxRef, fieldSpan: 'row',
                        field: resolveFieldBoxColors(theme, pressable.focused ? 'focused' : 'idle'),
                        secondary: !shared && counts.source === 'default' && !unreadable ? t('common.default') : null, secondaryColor: theme.colors.text.tertiary,
                        quietValue: shown === undefined, quietValueColor: theme.colors.text.secondary,
                    })}
                </HappierPressable>}
                onSelect={select} /> : <PlainValue text={detail} set={shown !== undefined} />}
            {lines}
        </FieldColumn>} />;
}

/** The field with its lines under it: a fixed column beside the words, the whole row on a phone. */
function FieldColumn(props: Readonly<{ children: React.ReactNode }>) {
    const layout = React.useContext(HappierPageRowFieldLayoutContext);
    const width = layout?.stacked ? '100%' : Math.min(FIELD_BOX_METRICS.inlineMinWidthPx, layout?.maxWidthPx ?? Infinity);
    // Beside the words the row lends its own padding to what stands at its end; this column starts with the title.
    return <View style={{ width, paddingVertical: layout?.stacked ? 0 : HAPPIER_PAGE_METRICS.rowPaddingVerticalPx }}>{props.children}</View>;
}

/** What nobody can change here is words, not a field. */
function PlainValue(props: Readonly<{ text: string; set: boolean }>) {
    const stacked = React.useContext(HappierPageRowFieldLayoutContext)?.stacked === true;
    return <View style={[styles.plain, stacked ? null : styles.plainEnd]}>
        <Text variant="label" emphasis={props.set ? 'medium' : undefined} style={[props.set ? styles.plainSet : styles.plainUnset, stacked ? null : styles.plainTextEnd]}>{props.text}</Text>
    </View>;
}

/** One quiet line under the field. Its box reaches past the field, so the words or the chevron end on the field's edge. */
function UnderLine(props: Readonly<{
    testID: string; text: string; accessibilityLabel?: string;
    /** A number is how many other values there are: the pile beside the words is as high. */
    mark?: number | 'lock' | 'key';
    open?: boolean; disabled?: boolean; onPress?: () => void;
}>) {
    const { theme } = useUnistyles();
    const stacked = React.useContext(HappierPageRowFieldLayoutContext)?.stacked === true;
    const box = [styles.line, stacked ? styles.lineStacked : styles.lineEnd];
    const content = (active: boolean) => {
        const color = active ? theme.colors.text.primary : theme.colors.text.secondary;
        return <>
            {typeof props.mark === 'number' ? <Pile others={props.mark} /> : props.mark ? <Icon name={props.mark} size={14} color={color} /> : null}
            <Text variant="body" style={{ color }}>{props.text}</Text>
            {props.onPress ? <Icon name={props.open ? 'caret-up' : 'caret-down'} size={11} color={theme.colors.text.tertiary} /> : null}
        </>;
    };
    if (!props.onPress) return <View testID={props.testID} style={box}>{content(false)}</View>;
    return <HappierPressable testID={props.testID} accessibilityRole="button" expanded={props.open} disabled={props.disabled}
        accessibilityLabel={props.accessibilityLabel} onPress={props.onPress} hitReach={LINE_REACH}
        style={state => [...box, state.hovered || state.pressed || props.open ? styles.lineActive : null]}>
        {state => content(state.hovered || state.pressed || props.open === true)}
    </HappierPressable>;
}

const LINE_REACH = { top: 4, bottom: 4 };

/** As many sheets as there are values, the one that counts on top. */
function Pile(props: Readonly<{ others: number }>) {
    const { theme } = useUnistyles();
    const count = Math.min(3, props.others);
    return <Svg width={20} height={17} viewBox="0 0 22 18">
        {Array.from({ length: count }, (_, index) => <Rect key={index} x={3 + (count - index) * 2.6} y={1.5 + index * 0.4 + (count - index) * 0.2}
            width={11} height={13} rx={2.5} fill={theme.colors.surface.base} stroke={theme.colors.text.tertiary} strokeWidth={1.3} />)}
        <Rect x={1.5} y={3} width={11.5} height={13.5} rx={2.5} fill={theme.colors.text.primary} stroke={theme.colors.text.primary} strokeWidth={1.3} />
    </Svg>;
}

const styles = StyleSheet.create((theme) => ({
    field: { width: '100%' },
    plain: { minHeight: 32, justifyContent: 'center' },
    plainEnd: { alignItems: 'flex-end' },
    plainTextEnd: { textAlign: 'right' },
    plainSet: { color: theme.colors.text.primary },
    plainUnset: { color: theme.colors.text.secondary },
    line: {
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minHeight: 24, marginHorizontal: -theme.space.s6, marginTop: 5, marginBottom: -theme.space.s4,
        paddingHorizontal: theme.space.s6, borderRadius: theme.borderRadius.sm,
    },
    lineEnd: { alignSelf: 'flex-end' },
    lineStacked: { alignSelf: 'flex-start', minHeight: 30, marginTop: theme.space.s6 },
    lineActive: { backgroundColor: theme.colors.surface.selected },
    answer: { gap: theme.space.s12 },
    sentence: { color: theme.colors.text.primary, maxWidth: 620 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
}));
