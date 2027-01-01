import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, type HappierFocusable } from '@happier-dev/plugin-ui/presentation';
import type { LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import type { LeveledSettingNearerLayerV1, ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';

import type { ApprovalInvolvementControl } from '@/components/sessions/agentInput/components/ApprovalInvolvementSection';
import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { authoredLeveledSettingState } from '@/hooks/settings/authoredLeveledSettingState';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useWindowWidth } from '@/utils/platform/useWindowWidth';

import { APPROVAL_INVOLVEMENT_OPTIONS, approvalInvolvementTitle, approvalInvolvementWords, type ApprovalInvolvementChoice } from './approvalInvolvementWords';
import { LeveledSettingAnswer, QUIET_ICON_PX, readLeveledSettingAnswer } from './LeveledSettingAnswer';
import { LeveledSettingAskBox, useLeveledSettingAsk } from './LeveledSettingAsk';
import type { RefusedStartSetting } from './leveledSettingStartWords';
import { describeLeveledSettingPlace, insideSentence, type LeveledSettingNames } from './leveledSettingWords';
import {
    LEVELED_SETTING_GROUPS, offeredLeveledSetting, START_LEVELED_SETTING_IDS, type AuthoredLeveledSetting, type DeclaredSettingsOfOwner, type PresetLeveledSettingId,
} from './offeredLeveledSettings';

/** What a start brings with it: its own choices, and everything they are weighed against. */
export type LeveledSettingsOfStart = Readonly<{
    settings: LeveledSettingChoicesV1 | undefined;
    onChange: (settings: LeveledSettingChoicesV1) => void;
    context: ManagedSessionDefaultsContext;
    /** What the chosen Preset, Crew and Role bring. */
    setup: readonly LeveledSettingNearerLayerV1[];
    names: LeveledSettingNames;
    /** How much agents ask, as the composer's own control decides it; left out where this start has no such control. */
    involvement?: Pick<ApprovalInvolvementControl, 'value' | 'notes' | 'onChange'> & Readonly<{
        /** Takes this start's own level back; `next` counts from then on. */
        onReset: (next: ApprovalInvolvementChoice | undefined) => void;
    }>;
    /** What the chosen Agent declares itself. */
    declared?: readonly DeclaredSettingsOfOwner[];
    /** The Account this start belongs to, and what it calls the Groups it is in. */
    scope?: ServerAccountScope | null;
    groupNames?: ReadonlyMap<string, string | null>;
    /** The last start was refused, because this fixed setting can't be read where it would start. */
    refused?: Readonly<{ setting: RefusedStartSetting; retry: () => Promise<void> }> | null;
}>;

/** One of Happier's own by its id, or what the Agent declares. */
type StartSetting = PresetLeveledSettingId | DeclaredSettingsOfOwner['settings'][number];
const idOf = (setting: StartSetting): string => typeof setting === 'string' ? setting : setting.id;

const ownSettings = (start: LeveledSettingsOfStart, ids: readonly PresetLeveledSettingId[]) => ids.filter(id => id !== 'approvalInvolvement' || start.involvement);

/**
 * The level the composer's control shows where no stored choice explains it: a permission mode or an approval profile
 * was set on its own. Then the line names what counts and how to leave it, instead of whose choice it is.
 */
function levelSetApart(start: LeveledSettingsOfStart, settingId: string): NonNullable<LeveledSettingsOfStart['involvement']> | null {
    const { involvement } = start;
    if (settingId !== 'approvalInvolvement' || !involvement) return null;
    const { counts } = authoredStateOf(start, offeredLeveledSetting('approvalInvolvement'));
    return counts.status === 'available' && counts.value !== involvement.value ? involvement : null;
}

function stateOf<Value extends LeveledSettingChoicesV1[string] | undefined>(start: LeveledSettingsOfStart, setting: AuthoredLeveledSetting<Value>) {
    const state = authoredStateOf(start, setting);
    const { involvement } = start;
    if (setting.id !== 'approvalInvolvement' || !involvement) return state;
    const level = (value: unknown) => APPROVAL_INVOLVEMENT_OPTIONS.find(option => option.value === value)?.value;
    return { ...state,
        choose: async (value: Value) => { const chosen = level(value); if (chosen) involvement.onChange(chosen); },
        reset: async () => involvement.onReset(state.next.status === 'available' ? level(state.next.value) : undefined) };
}

function authoredStateOf<Value extends LeveledSettingChoicesV1[string] | undefined>(start: LeveledSettingsOfStart, setting: AuthoredLeveledSetting<Value>) {
    const state = authoredLeveledSettingState({ setting, source: 'request', settings: start.settings, onChange: start.onChange,
        context: start.context, others: start.setup, names: start.names, scope: start.scope, groupNames: start.groupNames });
    const refused = start.refused?.setting;
    if (refused?.settingId !== setting.id) return state;
    // This app may read what the computer can't. What the refusal says counts for the start.
    const { failure, source } = refused;
    const lock = { organization: refused.organization ?? describeLeveledSettingPlace(source, start.names) };
    const issue = failure.errorCode === 'settings_repair_required' ? { status: 'repair_required' as const } : { status: 'unavailable' as const, failure };
    return { ...state, counts: { ...issue, source, lock, groupConflict: false }, lock, canEdit: false };
}

/** The settings somebody chose or fixed for this start; the others are as Happier ships them. */
export function leveledSettingsSetForStart(start: LeveledSettingsOfStart): readonly StartSetting[] {
    return [...ownSettings(start, START_LEVELED_SETTING_IDS), ...(start.declared ?? []).flatMap(({ settings }) => settings)].filter(setting => {
        if (levelSetApart(start, idOf(setting))) return false;
        const { counts } = typeof setting === 'string' ? stateOf(start, offeredLeveledSetting(setting)) : stateOf(start, setting);
        return counts.status !== 'available' || counts.lock !== null || counts.groupConflict || counts.source !== 'default';
    });
}

// Half the gap to the next answer.
const CHOICE_REACH = { top: 3, bottom: 3, left: 3, right: 3 };

/** What will count before a Session starts, in whole sentences. A choice made here is for this one start. */
export const LeveledSettingsBeforeStart = React.memo(function LeveledSettingsBeforeStart(props: LeveledSettingsOfStart & Readonly<{
    maxHeight: number;
    /** Every setting in its group, instead of only those somebody set. */
    all: boolean;
    onAllChange: (all: boolean) => void;
    /** Why a choice can't reach where this would start. One made before can only be taken back. */
    refusal?: string | null;
    /** A phone names the pushed list beside its own Back. */
    named?: boolean;
}>) {
    const { theme } = useUnistyles();
    const { all, onAllChange: setAll } = props;
    const [open, setOpen] = React.useState<string | null>(null);
    // The refusal is gone while the next try runs; its line stays until that try is over.
    const [looking, setLooking] = React.useState<LeveledSettingsOfStart['refused']>(null);
    const refused = looking ?? props.refused;
    const start = refused === props.refused ? props : { ...props, refused };
    const refusedSetting = props.refused?.setting;
    React.useEffect(() => {
        if (!refusedSetting) return;
        setAll(false);
        setOpen(refusedSetting.settingId);
    }, [refusedSetting, setAll]);
    const tryAgain = refused ? { looking: looking !== null, press: () => {
        setLooking(refused);
        void refused.retry().finally(() => setLooking(null));
    } } : undefined;
    const phone = isMobileLayoutWidth(useWindowWidth());
    const list = (settings: readonly StartSetting[]) => settings.map((setting, index) => {
        const id = idOf(setting);
        const line = { start, tryAgain: id === refused?.setting.settingId ? tryAgain : undefined, refused: !!props.refusal, first: index === 0,
            open: open === id, phone, onToggle: () => setOpen(current => current === id ? null : id) };
        return typeof setting === 'string' ? <StartLine key={id} setting={offeredLeveledSetting(setting)} {...line} /> : <StartLine key={id} setting={setting} {...line} />;
    });
    const set = leveledSettingsSetForStart(start);
    // Each list's own button leaves with it. The other one takes the focus, so the picker isn't left without it and stays open.
    const backRef = React.useRef<HappierFocusable | null>(null);
    const allRef = React.useRef<HappierFocusable | null>(null);
    const shown = React.useRef(all);
    React.useLayoutEffect(() => {
        if (shown.current === all) return;
        shown.current = all;
        (all ? backRef : allRef).current?.focus();
    }, [all]);
    return <View testID="before-start" style={[styles.panel, { maxHeight: props.maxHeight }]}>
        {props.named ? null : <View style={styles.head}>
            {all ? <View style={styles.back}><IconButton controlRef={button => { backRef.current = button; }} testID="before-start.back" icon={<Icon name="arrow-left" size={QUIET_ICON_PX} color={theme.colors.text.secondary} />} variant="plain" accessibilityLabel={t('leveledSettings.start.backToSet')}
                onPress={() => setAll(false)} /></View> : null}
            <Text accessibilityRole="header" variant="heading" emphasis="semiBold" style={styles.title}>{t(all ? 'leveledSettings.start.all' : 'leveledSettings.start.title')}</Text>
        </View>}
        {props.refusal ? <Text testID="before-start.refusal" variant="body" style={styles.refusal}>{`${props.refusal} ${t('leveledSettings.start.takeBack')}`}</Text> : null}
        {/* Two lists: each one opens at its own top. */}
        <ScrollView key={all ? 'all' : 'set'} style={styles.lines} contentContainerStyle={styles.linesEnd} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {all ? [
                ...LEVELED_SETTING_GROUPS.map(({ id, settings }) => ({ id, title: t(`leveledSettings.start.groups.${id}`), settings: ownSettings(start, settings) })),
                ...(props.declared ?? []).map(({ owner, settings }) => ({ id: owner.key, title: t(`leveledSettings.owner.${owner.kind}`, { name: owner.name }), settings })),
            ].map(({ id: group, title, settings }, index) => <View key={group}>
                    <Text variant="meta" emphasis="medium" style={[styles.group, index === 0 ? styles.groupFirst : null]}>{title}</Text>
                    {list(settings)}
                </View>)
                : set.length > 0 ? list(set) : <Text testID="before-start.nobody" variant="body" style={styles.nobody}>{t('leveledSettings.start.nobody')}</Text>}
        </ScrollView>
        {all || props.refusal ? null : <HappierPressable controlRef={button => { allRef.current = button; }} testID="before-start.all" accessibilityRole="button" onPress={() => setAll(true)}
            style={state => [styles.all, state.hovered || state.pressed ? styles.active : null]}>
            <Text variant="label" emphasis="medium" style={styles.allText}>{t('leveledSettings.start.all')}</Text>
            <Icon name="caret-right" size={13} color={theme.colors.text.tertiary} />
        </HappierPressable>}
    </View>;
});

function StartLine<Value extends LeveledSettingChoicesV1[string] | undefined>(props: Readonly<{
    setting: AuthoredLeveledSetting<Value>; start: LeveledSettingsOfStart; refused: boolean; first: boolean; open: boolean; phone: boolean; onToggle: () => void;
    tryAgain?: React.ComponentProps<typeof LeveledSettingAnswer>['tryAgain'];
}>) {
    const { theme } = useUnistyles();
    const { open, setting } = props;
    const { options, words } = setting;
    const chosen = stateOf(props.start, setting);
    const state = props.refused && chosen.own.state === 'unset' ? { ...chosen, canEdit: false } : chosen;
    const { counts, names } = state;
    const answer = readLeveledSettingAnswer({ state, words, names });
    const testID = `before-start.${setting.id}`;
    const ask = useLeveledSettingAsk({ state, title: setting.title, words, mine: answer.mine, open });
    const apart = levelSetApart(props.start, setting.id);
    const said = apart ? apart.value === 'own_rules' ? insideSentence(approvalInvolvementTitle('own_rules')) : approvalInvolvementWords.say?.(apart.value)
        : answer.shown === undefined ? t('leveledSettings.start.unknown') : words.say?.(answer.shown) ?? insideSentence(words.short(answer.shown));
    const mark = counts.lock ? 'lock' : answer.unreadable ? 'key' : null;
    const brief = (value: (typeof options)[number]['value']) => {
        const figure = words.figure?.(value);
        return figure ? `${figure.amount} ${figure.unit}` : words.short(value);
    };
    const counted = apart ? apart.value === 'own_rules' ? null : approvalInvolvementWords.short(apart.value)
        : answer.shown === undefined ? null : words.short(answer.shown);
    return <View style={[styles.line, props.first ? null : styles.lineBelow]}>
        <HappierPressable testID={testID} accessibilityRole="button" expanded={open} onPress={props.onToggle} style={styles.lineHead}>
            <View style={styles.lineWords}>
                <Text variant="label" style={styles.say}>{setting.lead ?? setting.title}
                    <Text variant="label" style={styles.dot}>{' · '}</Text>
                    <Text variant="label" emphasis="medium" style={styles.value}>{said}</Text>
                </Text>
                {answer.source && !apart ? <View style={styles.from}>
                    {mark ? <Icon name={mark} size={13} color={theme.colors.text.secondary} /> : null}
                    <Text testID={`${testID}.from`} variant="body" style={styles.fromText}>{answer.source}</Text>
                </View> : null}
            </View>
            <Icon name={open ? 'caret-up' : 'caret-down'} size={13} color={theme.colors.text.tertiary} />
        </HappierPressable>
        {open ? <>
            {state.canEdit && !props.refused ? <View accessibilityRole="radiogroup" accessibilityLabel={t('leveledSettings.place.request')} style={[styles.choices, props.phone ? styles.choicesPhone : null]}>
                {options.map(option => {
                    const chosen = words.short(option.value) === counted;
                    return <HappierPressable key={option.id} testID={`${testID}:${option.id}`} accessibilityRole="radio" checked={chosen} hitReach={CHOICE_REACH} onPress={() => { void state.choose(option.value); }}
                        style={press => [styles.choice, props.phone ? styles.choicePhone : null, chosen ? styles.choiceOn : null, press.hovered || press.pressed ? styles.active : null]}>
                        <Text variant="body" emphasis="medium" style={styles.choiceText}>{brief(option.value)}</Text>
                    </HappierPressable>;
                })}
            </View> : null}
            {apart ? <Text testID={`${testID}.apart`} variant="body" style={styles.apart}>{t('leveledSettings.involvement.ownRulesHint')}</Text>
                : <LeveledSettingAnswer testID={testID} state={state} answer={answer} words={words} names={names} compact ask={ask} tryAgain={props.tryAgain} />}
            {ask.box && !props.tryAgain ? <LeveledSettingAskBox testID={testID} box={ask.box} /> : null}
        </> : null}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    panel: { flexShrink: 1, minHeight: 0 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minHeight: 44, paddingTop: theme.space.s8, paddingBottom: theme.space.s4, paddingHorizontal: theme.space.s16 },
    title: { color: theme.colors.text.primary },
    // The arrow, not its round press area, stands on the lines' left edge.
    back: { marginLeft: -8 },
    lines: { flexShrink: 1, minHeight: 0 },
    linesEnd: { paddingBottom: theme.space.s8 },
    group: { color: theme.colors.text.secondary, paddingHorizontal: theme.space.s16, paddingTop: theme.space.s16, paddingBottom: theme.space.s2 },
    groupFirst: { paddingTop: theme.space.s4 },
    nobody: { color: theme.colors.text.secondary, paddingHorizontal: theme.space.s16, paddingTop: theme.space.s4, paddingBottom: theme.space.s10 },
    refusal: { color: theme.colors.text.primary, paddingHorizontal: theme.space.s16, paddingTop: theme.space.s4, paddingBottom: theme.space.s8 },
    line: { paddingHorizontal: theme.space.s16 },
    lineBelow: { borderTopWidth: 1, borderTopColor: theme.colors.border.default },
    lineHead: { flexDirection: 'row', alignItems: 'center', gap: 11, paddingVertical: theme.space.s10 },
    lineWords: { flex: 1, minWidth: 0 },
    say: { color: theme.colors.text.secondary },
    dot: { color: theme.colors.text.tertiary },
    value: { color: theme.colors.text.primary },
    from: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    fromText: { color: theme.colors.text.secondary },
    apart: { color: theme.colors.text.secondary, paddingTop: theme.space.s12, paddingBottom: theme.space.s16 },
    choices: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6, marginTop: 14 },
    choicesPhone: { marginTop: 0, marginBottom: theme.space.s16 },
    choice: {
        flexGrow: 1, flexShrink: 0, minHeight: 30, alignItems: 'center', justifyContent: 'center', paddingHorizontal: theme.space.s8,
        borderRadius: theme.borderRadius.md, borderWidth: 1, borderColor: theme.colors.edge.default,
    },
    choicePhone: { minWidth: '30%', minHeight: 36 },
    choiceOn: { borderColor: theme.colors.text.primary, borderWidth: 1.5 },
    choiceText: { color: theme.colors.text.primary },
    all: {
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 46, paddingHorizontal: theme.space.s16,
        borderTopWidth: 1, borderTopColor: theme.colors.border.default,
    },
    allText: { flex: 1, color: theme.colors.text.primary },
    active: { backgroundColor: theme.colors.surface.selected },
}));
