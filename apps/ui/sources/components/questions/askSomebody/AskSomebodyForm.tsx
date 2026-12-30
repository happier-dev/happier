import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList, joinHappierFacts, type HappierRadioChoiceOption } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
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
    /** Said after the name: whose it is, or a handle where two people share a name. */
    tag: string;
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

/** `offer`: closed to them, and the person may open it. `stays`: closed. `open`: they can read it already. */
export type SourceAccess = 'offer' | 'stays' | 'open';

/** The one window for a question the person doesn't want to answer alone (lab story 6): who, what they get, one line. */
export function AskSomebodyForm(props: Readonly<{
    picks: readonly AskPick[];
    loading: boolean;
    cards: readonly AskCard[];
    /** One title per source chat, with null for a title that is unavailable. */
    sources: readonly (string | null)[];
    value: AskSomebodyValue;
    /** Giving the answer away; absent where nobody but the person may answer. `closed` says why none of these can go to this one. */
    give: Readonly<{ closed: string | null }> | null;
    /** They can't answer in the chats yet, which giving needs. Nothing is opened to them without this press. */
    shareFirst: Readonly<{ count: number; line: string; onShare: () => void }> | null;
    /** Whether the chosen person can open those chats: `offer` leaves it to the switch, null says nothing. */
    access: SourceAccess | null;
    onChange: (change: Partial<AskSomebodyValue>) => void;
    onSomebodyElse: () => void;
    /** Approvals were picked too and stay behind. */
    approvalsStay?: boolean;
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
    const chats = props.sources.length;
    const opened = props.access === 'open' || (props.access === 'offer' && value.share);
    const options = React.useMemo<HappierRadioChoiceOption[]>(() => props.picks.map(entry => ({ id: entry.id, title: entry.name,
        tag: entry.tag, description: entry.line, leading: entry.mark })), [props.picks]);
    const giving = value.mayAnswer && props.give !== null && props.give.closed === null;
    const given = giving ? cards.filter(card => !card.stays) : [];
    const kept = giving ? cards.filter(card => card.stays) : [];
    const shareFirst = giving && person ? props.shareFirst : null;

    return <View style={styles.form}>
        <View style={styles.who}>
            {options.length > 0 || props.loading ? <HappierRadioChoiceList<string> presentation="open" theme={pluginTheme} testIDPrefix="ask-somebody.who"
                accessibilityLabel={t('askSomebody.who')} options={options} value={value.pick} disabled={props.disabled}
                loadingRows={{ count: 4, leading: true, testID: 'ask-somebody.loading' }} onChange={id => onChange({ pick: id })} />
                : <Text variant="body" style={styles.quiet}>{t('askSomebody.nobody')}</Text>}
            <TextLinkButton testID="ask-somebody.somebody-else" size="meta" label={t('askSomebody.somebodyElse')} disabled={props.disabled}
                onPress={props.onSomebodyElse} />
        </View>
        {pick ? <View style={styles.mode}>
            {props.give ? <SegmentedTabBar<'mine' | 'theirs'> role="radiogroup" accessibilityLabel={t('askSomebody.sendMode')}
                testIDPrefix="ask-somebody.mode" activeTabId={giving ? 'theirs' : 'mine'} disabled={props.disabled} labelSize="field"
                tabs={[{ id: 'mine', label: t('askSomebody.iSend', { count }) }, { id: 'theirs', label: t('askSomebody.theyAnswer', { count }),
                    disabled: props.give.closed !== null, unavailableReason: props.give.closed ?? undefined }]}
                onSelectTab={id => onChange({ mayAnswer: id === 'theirs' })} /> : null}
            <Text testID="ask-somebody.mode.line" variant="body" accessibilityLiveRegion="polite" style={styles.quiet}>
                {!giving ? `${props.give?.closed ? `${props.give.closed}. ` : ''}${t('askSomebody.iSendLine', { name: pick.name })}`
                    : person ? t('askSomebody.personAnswersLine', { name: pick.name })
                        : t('askSomebody.agentAnswersLine', { name: pick.name, count })}
            </Text>
        </View> : null}
        {person ? <View testID="ask-somebody.gets">
            <Text role="heading" aria-level={2} variant="heading" style={styles.getsTitle}>{t('askSomebody.gets', { name: pick.name })}</Text>
            <Gets icon="check" title={t('askSomebody.getsQuestions', { count })} first />
            <Gets icon="check" title={t('askSomebody.getsLine')} />
            {value.picked.map((text, index) => <Passage key={index} text={text} disabled={props.disabled}
                onRemove={() => onChange({ picked: value.picked.filter((_, at) => at !== index) })} />)}
            {shareFirst ? <Gets icon="lock" quiet testID="ask-somebody.share-first" title={t('askSomebody.source', { count: chats, title: props.sources[0] ?? '' })} line={shareFirst.line}>
                <RoundButton testID="ask-somebody.share" size="small" display="secondary" title={t('askSomebody.shareFirst', { count: shareFirst.count })}
                    disabled={props.disabled} onPress={shareFirst.onShare} />
            </Gets> : props.access ? <Gets icon={opened ? 'check' : 'lock'} quiet={!opened} testID="ask-somebody.source"
                title={t('askSomebody.source', { count: chats, title: props.sources[0] ?? '' })}
                line={props.access === 'open' ? t('askSomebody.alreadyOpen', { name: pick.name, count: chats })
                    : value.share && opened ? t('askSomebody.sourceOpen', { name: pick.name, count: chats }) : t('askSomebody.sourceStays', { count: chats })}>
                {props.access === 'offer' ? <>
                    <Text variant="body" style={styles.quiet}>{t('askSomebody.canOpen', { count: chats })}</Text>
                    <Switch testID="ask-somebody.can-open" value={value.share} disabled={props.disabled}
                        accessibilityLabel={t('askSomebody.canOpen', { count: chats })} onValueChange={share => onChange({ share })} />
                </> : null}
            </Gets> : null}
        </View> : null}
        {count > 1 && pick ? <View style={[styles.groups, phone && styles.stacked]}>
            {giving ? <>
                <Cards title={t('askSomebody.mayAnswer', { name: pick.name })} cards={given} columns={kept.length > 0 || phone ? 1 : 2} />
                <Cards title={t('askSomebody.youAnswer')} cards={kept} columns={given.length > 0 || phone ? 1 : 2} />
            </> : <Cards title={t('askSomebody.looksAt', { name: pick.name })} cards={cards.map(card => ({ ...card, stays: undefined }))} columns={phone ? 1 : 2} />}
        </View> : null}
        {props.approvalsStay ? <View testID="ask-somebody.approvals-stay" style={styles.stay}>
            <Icon name="lock" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            <Text variant="body" style={[styles.quiet, styles.grow]}>{t('askSomebody.permissionsStay')}</Text>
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
                <Text variant="body" emphasis="medium" numberOfLines={3}>{card.question}</Text>
                {card.stays || card.from ? <Text variant="meta" style={styles.quiet}>{joinHappierFacts(card.stays, card.from)}</Text> : null}
            </View>)}
        </View>
    </View>;
}

function Gets(props: React.PropsWithChildren<Readonly<{ icon: IconName; title: string; line?: string; first?: boolean; quiet?: boolean; testID?: string }>>) {
    const { theme } = useUnistyles();
    return <View testID={props.testID} style={[styles.gets, !props.first && styles.ruled]}>
        <Icon name={props.icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
        <View style={styles.grow}>
            <Text variant="body" style={props.quiet && styles.quiet}>{props.title}</Text>
            {props.line ? <Text variant="meta" style={styles.quiet}>{props.line}</Text> : null}
        </View>
        {props.children}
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
    form: { gap: theme.space.s16 },
    who: { gap: theme.space.s10, alignItems: 'stretch' },
    mode: { gap: theme.space.s8 },
    quiet: { color: theme.colors.text.secondary },
    grow: { flex: 1, minWidth: 0 },
    groups: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10 },
    stacked: { flexDirection: 'column', alignItems: 'stretch' },
    group: { flex: 1, minWidth: 0, gap: theme.space.s8, padding: theme.space.s10, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    groupHead: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: theme.space.s4 },
    cards: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6 },
    card: { flexBasis: '100%', flexGrow: 1, minWidth: 0, minHeight: 48, justifyContent: 'center', gap: theme.space.s2, paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s6,
        borderRadius: theme.borderRadius.md, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    half: { flexBasis: '40%' },
    getsTitle: { marginBottom: theme.space.s4 },
    gets: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, minHeight: 36, paddingVertical: theme.space.s4 },
    stay: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s6 },
    ruled: { borderTopWidth: 1, borderTopColor: theme.colors.border.default },
    lineBlock: { gap: theme.space.s8 },
}));
