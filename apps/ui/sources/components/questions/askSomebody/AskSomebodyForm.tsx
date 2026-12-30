import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList, joinHappierFacts, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

/** One who can be asked, as the window shows them. */
export type AskPick = Readonly<{
    id: string;
    name: string;
    kind: 'asker' | 'agent' | 'session' | 'bot' | 'person';
    /** Said instead of the kind: a person's handle. */
    tag?: string;
    mark: React.ReactNode;
    /** What they read, then what else asking them does. */
    line: string;
}>;

/** One question of the request, as its card shows it. */
export type AskCard = Readonly<{
    key: string;
    question: string;
    /** Who asked, where the questions come from several Sessions. */
    from?: string;
    /** Why it can't be given away. */
    stays?: string;
}>;

export type AskSomebodyValue = Readonly<{
    pick: string | null;
    mayAnswer: boolean;
    line: string;
    picked: readonly string[];
    share: boolean;
}>;

/** The one window for a question the person doesn't want to answer alone (lab story 6): who, what they get, one line. */
export function AskSomebodyForm(props: Readonly<{
    picks: readonly AskPick[];
    loading: boolean;
    cards: readonly AskCard[];
    /** How many chats the questions come from. */
    sources: number;
    value: AskSomebodyValue;
    /** Giving the answer away; absent where nobody but the person may answer. */
    canGive: boolean;
    /** The person is known not to read one of the Sessions, and could be let in. */
    canShare: boolean;
    onChange: (change: Partial<AskSomebodyValue>) => void;
    onSomebodyElse: () => void;
    /** Absent where there is no chat to pick from. */
    onAddPassage?: () => void;
    disabled?: boolean;
}>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const phone = useDeviceType() === 'phone';
    const { value, onChange, cards } = props;
    const count = cards.length;
    const pick = props.picks.find(entry => entry.id === value.pick) ?? null;
    const person = pick?.kind === 'person';
    const options = React.useMemo<HappierRadioChoiceOption[]>(() => props.picks.map(entry => ({ id: entry.id, title: entry.name,
        tag: entry.tag ?? t(`askSomebody.kinds.${entry.kind}`), description: entry.line, leading: entry.mark })), [props.picks]);
    const given = value.mayAnswer ? cards.filter(card => !card.stays) : [];
    const kept = value.mayAnswer ? cards.filter(card => card.stays) : [];

    return <View style={styles.form}>
        <View style={styles.who}>
            {options.length > 0 || props.loading ? <HappierRadioChoiceList<string> presentation="rows" theme={pluginTheme} testIDPrefix="ask-somebody.who"
                accessibilityLabel={t('askSomebody.who')} options={options} value={value.pick} disabled={props.disabled}
                loadingRows={{ count: 4, leading: true, testID: 'ask-somebody.loading' }} onChange={id => onChange({ pick: id })} />
                : <Text variant="body" style={styles.quiet}>{t('askSomebody.nobody')}</Text>}
            <TextLinkButton testID="ask-somebody.somebody-else" size="meta" label={t('askSomebody.somebodyElse')} disabled={props.disabled}
                accessibilityHint={t('askSomebody.somebodyElseDescription')} onPress={props.onSomebodyElse} />
        </View>
        {pick ? <View style={styles.mode}>
            {props.canGive ? <SegmentedTabBar<'mine' | 'theirs'> role="radiogroup" accessibilityLabel={t('askSomebody.sendMode')}
                testIDPrefix="ask-somebody.mode" activeTabId={value.mayAnswer ? 'theirs' : 'mine'} labelSize="field"
                tabs={[{ id: 'mine', label: t('askSomebody.iSend', { count }) }, { id: 'theirs', label: t('askSomebody.theyAnswer', { count }) }]}
                onSelectTab={id => onChange({ mayAnswer: id === 'theirs' })} /> : null}
            <Text testID="ask-somebody.mode.line" variant="body" accessibilityLiveRegion="polite" style={styles.quiet}>
                {!value.mayAnswer ? t('askSomebody.iSendLine', { name: pick.name })
                    : person ? t('askSomebody.personAnswersLine', { name: pick.name })
                        : t('askSomebody.agentAnswersLine', { name: pick.name, count })}
            </Text>
        </View> : null}
        {person ? <View testID="ask-somebody.gets">
            <Text role="heading" aria-level={2} variant="heading" style={styles.getsTitle}>{t('askSomebody.gets', { name: pick.name })}</Text>
            <Gets icon="check" title={t('askSomebody.getsQuestions', { count })} first />
            {value.line.trim() ? <Gets icon="check" title={t('askSomebody.getsLine')} /> : null}
            {value.picked.map((text, index) => <Passage key={index} text={text} disabled={props.disabled}
                onRemove={() => onChange({ picked: value.picked.filter((_, at) => at !== index) })} />)}
            {props.canShare ? <Gets icon={value.share ? 'check' : 'lock'} title={t('askSomebody.source', { count: props.sources })}
                line={value.share ? t('askSomebody.sourceOpen', { name: pick.name, count: props.sources }) : t('askSomebody.sourceStays', { count: props.sources })}>
                <Text variant="meta" style={styles.quiet}>{t('askSomebody.shareFirst', { count: props.sources })}</Text>
                <Switch testID="ask-somebody.can-open" value={value.share} disabled={props.disabled}
                    accessibilityLabel={t('askSomebody.shareFirst', { count: props.sources })} onValueChange={share => onChange({ share })} />
            </Gets> : null}
        </View> : null}
        {count > 1 && pick ? <View style={[styles.groups, phone && styles.stacked]}>
            {value.mayAnswer ? <>
                <Cards title={t('askSomebody.mayAnswer', { name: pick.name })} cards={given} columns={kept.length > 0 || phone ? 1 : 2} />
                <Cards title={t('askSomebody.youAnswer')} cards={kept} columns={given.length > 0 || phone ? 1 : 2} />
            </> : <Cards title={t('askSomebody.looksAt', { name: pick.name })} cards={cards.map(card => ({ ...card, stays: undefined }))} columns={phone ? 1 : 2} />}
        </View> : null}
        <View style={styles.lineBlock}>
            <FieldItem label={person ? t('askSomebody.lineFor', { name: pick.name }) : t('askSomebody.addLabel')}>
                <FieldTextInput testID="ask-somebody.line" value={value.line} editable={!props.disabled} multiline minLines={1} growWithText
                    accessibilityLabel={person ? t('askSomebody.lineFor', { name: pick.name }) : t('askSomebody.addLabel')}
                    placeholder={t(person ? 'askSomebody.linePlaceholder' : 'askSomebody.addPlaceholder')}
                    onChangeText={line => onChange({ line })} />
            </FieldItem>
            {!person && value.picked.length > 0 ? <View>
                {value.picked.map((text, index) => <Passage key={index} text={text} disabled={props.disabled}
                    onRemove={() => onChange({ picked: value.picked.filter((_, at) => at !== index) })} />)}
            </View> : null}
            {/* Who asked knows the whole chat, so nothing needs picking for it. */}
            {pick && pick.kind !== 'asker' && props.onAddPassage ? <TextLinkButton testID="ask-somebody.add-passage" size="meta"
                label={t('askSomebody.addPassage')} disabled={props.disabled} onPress={props.onAddPassage} /> : null}
        </View>
    </View>;
}

function Cards(props: Readonly<{ title: string; cards: readonly AskCard[]; columns: 1 | 2 }>) {
    if (props.cards.length === 0) return null;
    return <View style={styles.group}>
        <View style={styles.groupHead}>
            <Text role="heading" aria-level={2} variant="body" emphasis="semiBold" style={styles.grow}>{props.title}</Text>
            <Text variant="meta" style={styles.quiet}>{props.cards.length}</Text>
        </View>
        <View style={styles.cards}>
            {props.cards.map(card => <View key={card.key} testID={`ask-somebody.question.${card.key}`}
                style={[styles.card, props.columns === 2 && styles.half]}>
                <Text variant="body" emphasis="semiBold" numberOfLines={3}>{card.question}</Text>
                {card.stays || card.from ? <Text variant="meta" style={styles.quiet}>{joinHappierFacts(card.stays, card.from)}</Text> : null}
            </View>)}
        </View>
    </View>;
}

function Gets(props: React.PropsWithChildren<Readonly<{ icon: IconName; title: string; line?: string; first?: boolean }>>) {
    const { theme } = useUnistyles();
    return <View style={[styles.gets, !props.first && styles.ruled]}>
        <Icon name={props.icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
        <View style={styles.getsBody}>
            <View style={styles.getsText}>
                <Text variant="body">{props.title}</Text>
                {props.line ? <Text variant="meta" style={styles.quiet}>{props.line}</Text> : null}
            </View>
            {props.children ? <View style={styles.getsChoice}>{props.children}</View> : null}
        </View>
    </View>;
}

function Passage(props: Readonly<{ text: string; disabled?: boolean; onRemove: () => void }>) {
    const { theme } = useUnistyles();
    return <View testID="ask-somebody.passage" style={[styles.gets, styles.ruled]}>
        <Icon name="quotes" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
        <Text variant="body" numberOfLines={3} style={styles.grow}>{props.text}</Text>
        <IconButton iconName="x" variant="plain" accessibilityLabel={t('askSomebody.removePassage')}
            disabled={props.disabled} onPress={props.onRemove} />
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    form: { gap: theme.space.s24 },
    who: { gap: theme.space.s10, alignItems: 'stretch' },
    mode: { gap: theme.space.s8 },
    quiet: { color: theme.colors.text.secondary },
    grow: { flex: 1, minWidth: 0 },
    groups: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10 },
    stacked: { flexDirection: 'column', alignItems: 'stretch' },
    group: { flex: 1, minWidth: 0, gap: theme.space.s8, padding: theme.space.s10, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    groupHead: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: theme.space.s4 },
    cards: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6 },
    card: { flexBasis: '100%', flexGrow: 1, minWidth: 0, justifyContent: 'center', gap: theme.space.s2, paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s10,
        borderRadius: theme.borderRadius.md, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    half: { flexBasis: '40%' },
    getsTitle: { marginBottom: theme.space.s4 },
    gets: { flexDirection: 'row', alignItems: { xs: 'flex-start', md: 'center' }, gap: theme.space.s10, paddingVertical: theme.space.s8 },
    // A phone has no room for the sentence beside its switch.
    getsBody: { flex: 1, minWidth: 0, flexDirection: { xs: 'column', md: 'row' }, alignItems: { xs: 'stretch', md: 'center' }, gap: theme.space.s10 },
    getsText: { flexGrow: { xs: 0, md: 1 }, flexShrink: 1, flexBasis: { xs: 'auto', md: 0 }, minWidth: 0 },
    getsChoice: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s10 },
    ruled: { borderTopWidth: 1, borderTopColor: theme.colors.border.default },
    lineBlock: { gap: theme.space.s8 },
}));
