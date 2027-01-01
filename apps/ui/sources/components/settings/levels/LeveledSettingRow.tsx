import * as React from 'react';
import { View, type ScrollView } from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HappierPageRowFieldLayoutContext, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FIELD_BOX_METRICS } from '@/components/ui/forms/fieldBox';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { projectNameOnPage } from '@/hooks/projects/projectNameOnPage';
import type { LeveledSettingState } from '@/hooks/settings/useLeveledSetting';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { useWindowWidth } from '@/utils/platform/useWindowWidth';

import { LeveledSettingAnswer, QUIET_ICON_PX, readLeveledSettingAnswer } from './LeveledSettingAnswer';
import { LeveledSettingAskBox, LeveledSettingFailureLine, useLeveledSettingAsk } from './LeveledSettingAsk';
import { LeveledSettingField } from './LeveledSettingField';
import type { LeveledSettingWords } from './leveledSettingWords';

const CROSS_PX = 28;
const CROSS_GAP_PX = 14;
// What a finger reaches of the cross, the field and the line below it: each takes half of the narrow gap between
// two of them and the rest of its 44 on the free side.
const CROSS_REACH = { top: 13.5, bottom: 2.5 };
const FIELD_REACH = { top: 9.5, bottom: 2.5 };
const FIELD_UNDER_CROSS_REACH = { top: 2.5, bottom: 2.5 };
const STACKED_LINE_LAYOUT = Object.freeze({ maxWidthPx: null, stacked: true });
const LINE_REACH = { top: 2.5, bottom: 11.5 };

/** A change that wasn't stored, with the way to try it again, below its row. */
export function LeveledSettingFailure({ testID, failure, retry }: Readonly<{ testID: string; failure: ActionExecuteFailure; retry: () => Promise<void> }>) {
    return <LeveledSettingFailureLine testID={`${testID}.failure`}
        title={resolveActionExecutionErrorMessage(failure, t('common.saveError'), { closedCodesOnly: true })}
        action={{ label: t('common.retry'), onPress: retry }} />;
}

/**
 * One work setting on one page: its field, one quiet line with whose value counts, and the sheets behind that line.
 * `shared` is a page that sets a value for everybody (the shared Project, a Team): it shows only what stands there.
 */
export function LeveledSettingRow<Value>(props: Readonly<{
    testID: string; title: string; subtitle?: string; shared?: boolean;
    /** What the page calls its Project. Its shared source can have another name; the page keeps to its own title. */
    projectName?: string;
    state: LeveledSettingState<Value>;
    options: readonly Readonly<{ id: string; value: Value; icon?: React.ReactNode; category?: string }>[];
    words: LeveledSettingWords<Value>;
    /** The mark a value has beside its words in the field. */
    mark?: (value: Value) => React.ReactNode;
    /** The values to choose from couldn't be read. */
    optionsFailure?: Readonly<{ title: string; retry: () => void }> | null;
    /** The page's own control instead of the list of choices (a switch, picture tiles, a stepper), while the value is known and can be changed. */
    control?: Readonly<{ node: React.ReactNode; subtitle?: string;
        /** Below the words, across the row. */
        below?: boolean;
        /** The control rests: another one of the page says the value now. */
        resting?: boolean }>;
    /** Where a page lists only what somebody added: the cross that takes it out again. In a narrow part it ends the title's line. */
    takeOut?: Readonly<{ at: 'field' | 'title' }>;
    /** What a Session began with: nothing changes here, and the sentence speaks of then. */
    started?: boolean;
    /** The Bot's own face on its sheet. */
    botMark?: React.ReactNode;
    popoverBoundaryRef?: React.RefObject<ScrollView | null>;
}>) {
    const { theme } = useUnistyles();
    const phone = isMobileLayoutWidth(useWindowWidth());
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [whyOpen, setWhyOpen] = React.useState(false);
    const [bindingOpen, setBindingOpen] = React.useState(false);
    const { state, takeOut, words, testID } = props;
    // Something above this page fixed the value: then the page says that, not what its own document leaves open.
    const fixedAbove = props.shared === true && state.status === 'ready' && state.counts.lock !== null && !state.binding?.fixed;
    const shared = props.shared === true && !fixedAbove;
    // Just added and nothing chosen yet: its answers open at once, and the field says what counts until one is taken.
    const added = takeOut !== undefined && state.status === 'ready' && state.own.state === 'unset';
    const opensAtOnce = React.useRef(added);
    React.useEffect(() => { if (opensAtOnce.current) setMenuOpen(true); }, []);
    const names = { ...state.names, projectName: projectNameOnPage(props.projectName, state.names.projectName) };
    const answer = readLeveledSettingAnswer({ state, words, names, started: props.started });
    const source = shared ? null : answer.source;
    const ask = useLeveledSettingAsk({ state, title: props.title, words, mine: answer.mine, open: whyOpen && source !== null && !props.started });
    if (state.status !== 'ready') return <Item testID={testID} title={props.title} subtitle={props.subtitle} subtitleLines={0}
        detail={state.status === 'loading' ? t('common.loading') : t('common.unavailable')} mode="info" showChevron={false} />;

    const { counts, own } = state;
    const shown = shared ? own.state === 'chosen' ? own.value : undefined : answer.shown;
    // What a shared document leaves open depends on whoever uses it, so no value is named there.
    const unset = added && state.canEdit ? shared || state.next.status !== 'available' ? t('leveledSettings.work.useDefault') : answer.backTitle : null;
    const unreadable = shared ? own.state === 'unreadable' : answer.unreadable;
    const detail = unset ?? (shown !== undefined ? words.field(shown) : unreadable ? t('leveledSettings.source.unreadable') : t('leveledSettings.notSet'));
    const chosen = own.state === 'chosen' ? own.value : undefined;
    // Two Roles can share a name, so the value itself decides first. Other values that say the same are the same choice.
    const optionId = (value: Value | undefined) => value === undefined ? undefined
        : (props.options.find(option => option.value === value) ?? props.options.find(option => words.short(option.value) === words.short(value)))?.id;
    // A value from another release or an Action still shows as the chosen line, though the menu doesn't offer it.
    const extra = chosen !== undefined && optionId(chosen) === undefined ? [{ id: 'own', value: chosen }] : [];
    const options = [...props.options, ...extra];
    const editable = state.canEdit;
    const control = editable && !shared && !unreadable && shown !== undefined ? props.control : undefined;
    const { binding } = state;
    const select = (id: string) => {
        const option = options.find(candidate => candidate.id === id);
        if (option) state.choose(option.value);
    };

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
            onPress={fixedAbove ? undefined : () => setWhyOpen(open => !open)} mark={counts.lock ? 'lock' : unreadable ? 'key' : answer.behind.length + answer.apart.length} text={source} /> : null}
    </>;
    const fan = source && whyOpen ? <LeveledSettingAnswer testID={testID} state={state} answer={answer} words={words} names={names}
        onChooseMine={control ? undefined : () => setMenuOpen(true)} botMark={props.botMark} ask={ask} /> : null;
    const below = !fan && !state.failure && !props.optionsFailure ? undefined : <>
        {fan}
        {fan && ask.box ? <LeveledSettingAskBox testID={testID} box={ask.box} /> : null}
        {state.failure ? <LeveledSettingFailure testID={testID} failure={state.failure} retry={state.retry} /> : null}
        {props.optionsFailure ? <LeveledSettingFailureLine testID={`${testID}.options`} title={props.optionsFailure.title}
            action={{ label: t('common.retry'), onPress: props.optionsFailure.retry }} /> : null}
    </>;
    // Its line stands where the line of a field stands: at the row's end, and at its start on a phone.
    if (control) return <Item testID={testID} title={props.title} subtitle={control.subtitle ?? props.subtitle} subtitleLines={0} showChevron={false} dimmed={control.resting}
        accessoryLayout={control.below ? 'stacked' : 'inline'} rightElement={control.node} bottomElementOutsidePressable
        bottomElement={source || below ? <HappierPageRowFieldLayoutContext.Provider value={phone ? STACKED_LINE_LAYOUT : null}>
            <View style={styles.underControl}>{lines}</View>{below ? <View style={styles.belowControl}>{below}</View> : null}
        </HappierPageRowFieldLayoutContext.Provider> : undefined} />;
    const cross = takeOut ? <TakeOutCross testID={`${testID}.takeOut`} at={takeOut.at} name={props.title} disabled={state.saving} onPress={state.reset} /> : null;
    const crossByField = takeOut?.at === 'field' ? CROSS_PX + CROSS_GAP_PX : undefined;
    const selectedId = unset !== null ? null : (shared ? optionId(chosen) : optionId(shown)) ?? extra[0]?.id ?? null;

    return <Item testID={editable ? undefined : testID} title={props.title} subtitle={props.subtitle} subtitleLines={0} mode="info" showChevron={false}
        contentAlign="start" accessoryLayout={props.started || takeOut?.at === 'title' ? 'stacked' : 'adaptive'} fieldAccessory bottomElement={below} bottomElementOutsidePressable
        {...(takeOut?.at === 'title' ? { titleMeta: cross, titleLines: 0 } : {})} fieldAccessorySiblingPx={crossByField}
        rightElement={<FieldColumn started={props.started} beside={takeOut?.at === 'field' ? cross : null}>
            {editable ? <LeveledSettingField testID={testID} title={props.title} subtitle={props.subtitle} detail={detail} quiet={shown === undefined || unset !== null}
                secondary={unset === null && !shared && counts.source === 'default' && !unreadable && detail !== t('common.default') ? t('common.default') : null}
                options={options.map(({ value, ...option }) => ({ ...option, title: words.field(value) }))} selectedId={selectedId}
                leading={shown === undefined || unset !== null ? undefined : props.mark?.(shown)}
                // Where the cross takes a choice out of the list, and nothing is known to come back, the menu holds only values.
                back={own.state === 'unset' || shared && takeOut ? undefined : shared
                    ? { title: t('leveledSettings.notSet'), subtitle: t('leveledSettings.everybodyKeepsTheirs'), onBack: state.reset }
                    : { title: answer.backTitle, onBack: state.reset }}
                hitReach={takeOut?.at === 'title' ? FIELD_UNDER_CROSS_REACH : FIELD_REACH}
                disabled={state.saving} open={menuOpen} onOpenChange={setMenuOpen} popoverBoundaryRef={props.popoverBoundaryRef}
                onSelect={select} /> : <PlainValue text={detail} set={shown !== undefined} />}
            {lines}
        </FieldColumn>} />;
}

/** The cross that takes a setting somebody added out of a list again. */
export function TakeOutCross(props: Readonly<{ testID: string; at: 'field' | 'title'; name: string; disabled?: boolean; onPress: () => void }>) {
    const { theme } = useUnistyles();
    return <View style={props.at === 'title' ? styles.crossByTitle : styles.crossByField}>
        <IconButton testID={props.testID} icon={<Icon name="x" size={QUIET_ICON_PX} color={theme.colors.text.secondary} />} variant="plain" size={CROSS_PX} disabled={props.disabled} interactiveTargetEdgesPx={props.at === 'title' ? CROSS_REACH : undefined}
            accessibilityLabel={t('leveledSettings.takeOut', { name: props.name })} onPress={props.onPress} />
    </View>;
}

/** The field with its lines under it: a fixed column beside the words, the whole row on a phone. */
function FieldColumn(props: Readonly<{ started?: boolean; beside?: React.ReactNode; children: React.ReactNode }>) {
    const layout = React.useContext(HappierPageRowFieldLayoutContext);
    const width = layout?.stacked ? '100%' : Math.min(FIELD_BOX_METRICS.inlineMinWidthPx, layout?.maxWidthPx ?? Infinity);
    // Beside the words the row lends its own padding to what stands at its end; this column starts with the title.
    const paddingVertical = layout?.stacked ? 0 : HAPPIER_PAGE_METRICS.rowPaddingVerticalPx;
    if (!props.beside) return <View style={[{ width, paddingVertical }, props.started ? styles.started : null]}>{props.children}</View>;
    return <View style={[styles.beside, { paddingVertical }]}><View style={layout?.stacked ? styles.fill : { width }}>{props.children}</View>{props.beside}</View>;
}

/** What nobody can change here is words, not a field. */
function PlainValue(props: Readonly<{ text: string; set: boolean }>) {
    const stacked = React.useContext(HappierPageRowFieldLayoutContext)?.stacked === true;
    return <View style={stacked ? null : [styles.plain, styles.plainEnd]}>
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
    const phone = isMobileLayoutWidth(useWindowWidth());
    const box = [styles.line, stacked ? styles.lineStacked : styles.lineEnd, stacked && phone ? styles.linePhone : null];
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
    plain: { minHeight: 32, justifyContent: 'center' },
    // Without a field's frame only the space says which value belongs to which title.
    started: { marginTop: -theme.space.s4, paddingBottom: theme.space.s12 },
    plainEnd: { alignItems: 'flex-end' },
    plainTextEnd: { textAlign: 'right' },
    plainSet: { color: theme.colors.text.primary },
    plainUnset: { color: theme.colors.text.secondary },
    line: {
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minHeight: 24, marginHorizontal: -theme.space.s6, marginTop: 5, marginBottom: -theme.space.s4,
        paddingHorizontal: theme.space.s6, borderRadius: theme.borderRadius.sm,
    },
    lineEnd: { alignSelf: 'flex-end' },
    lineStacked: { alignSelf: 'flex-start' },
    linePhone: { minHeight: 30, marginTop: theme.space.s6 },
    lineActive: { backgroundColor: theme.colors.surface.selected },
    beside: { flexDirection: 'row', alignItems: 'flex-start', gap: CROSS_GAP_PX },
    // The row's own padding above it is already the gap.
    underControl: { marginTop: -theme.space.s8 },
    belowControl: { marginTop: theme.space.s12 },
    fill: { flex: 1, minWidth: 0 },
    crossByField: { marginTop: theme.space.s2, marginRight: -theme.space.s6 },
    // The title keeps its line's height, and the glyph ends on the row's edge.
    crossByTitle: { marginVertical: -theme.space.s4, marginRight: -theme.space.s8 },
}));
