import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierChoiceField, HappierDisclosureToggle, HappierField, HappierFieldRow } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useCoreDisclosureToggleBinding } from '@/components/ui/lists/DisclosureCaret';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { AssignmentOutgoingLine } from './assignmentOutgoingLine';
import { useDeviceType } from '@/utils/platform/responsive';
import { joinList } from '@/utils/text/joinList';

/** One sentence, with the way to repair it where there is one. */
export type AssignmentStartProblem = Readonly<{ sentence: string; repair?: Readonly<{ label: string; onPress: () => void }> }>;

/** One connection that can say an issue was given to this person. */
export type AssignmentStartSource = Readonly<{
    id: string;
    /** "GitHub" */
    name: string;
    /** "octo-org/example-app": what the connection reads. */
    place: string;
    /** Small beside an issue's number, larger at the head of its row. */
    mark: (size: 'inline' | 'column') => React.ReactNode;
    /** Who the person is on this connection. */
    you: string | null;
    /** The work reads this connection with the computer's own login, not with the person's. */
    computerLogin?: boolean;
    on: boolean;
    /** What only the person can say about it, once turning it on asked. */
    question?: React.ReactNode;
    approvalNotice?: string;
    /** Why it can't be used here. */
    unavailable?: AssignmentStartProblem;
}>;

/** An open issue of the person's, so the picture shows their own work. */
export type AssignmentStartExample = Readonly<{ id: string; sourceId: string; label: string; title: string }>;
export type AssignmentStartResponder = Readonly<{ id: string; name: string; mark: React.ReactNode }>;
export type AssignmentStartValue = Readonly<{ /** null: no limit. */ atOnce: number | null; responderId: string | null }>;

const AT_ONCE = [1, 2, 3];
const MOST_CARDS = 3;
/** The choice field's stand-in for "No limit". */
const NO_LIMIT = 0;

/** The footer's one line, with the person it is about. */
export function OnlyYours() {
    const { theme } = useUnistyles();
    return <View style={styles.onlyYours}>
        <Icon name="user-circle" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
        <Text variant="meta" style={styles.quiet}>{t('assignmentStart.onlyYours')}</Text>
    </View>;
}

/** The one window behind "Start by itself…": what happens, how many at once, with whom, and where the issues come from. */
export function AssignmentStartForm(props: Readonly<{
    sources: readonly AssignmentStartSource[];
    examples: readonly AssignmentStartExample[];
    failedSourceIds?: readonly string[];
    responders: readonly AssignmentStartResponder[];
    value: AssignmentStartValue;
    /** The computer the work happens on, once it is known. */
    computer: string | null;
    /** Where on it each issue is worked on: the saved choice, else a worktree of its own. */
    checkout?: 'newWorktree' | 'folder';
    /** Keep awake is on there and holds. */
    staysOn?: boolean;
    /** It is on: only the picture, and what keeps it from working. */
    on?: boolean;
    problem?: AssignmentStartProblem | null;
    /** What the start asks before it sends anything; left out where that isn't known. */
    outgoing?: AssignmentOutgoingLine;
    disabled?: boolean;
    initialOptionsOpen?: boolean;
    /** Counts the presses that found a question open: each one leads the person to it. */
    asked?: number;
    onChange: (change: Partial<AssignmentStartValue>) => void;
    onSource: (id: string, on: boolean) => void;
    /** Present once the Workflow exists. */
    onOpenWorkflow?: () => void;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const fieldTheme = usePluginUiTheme(theme);
    const disclosure = useCoreDisclosureToggleBinding();
    const { value, sources, onChange } = props;
    const used = sources.filter(source => source.on && !source.unavailable);
    const firstQuestion = sources.find(source => source.question)?.id;
    const usedNames = [...new Set(used.map(source => source.name))];
    const names = joinList(usedNames);
    const [optionsOpen, setOptionsOpen] = React.useState(props.initialOptionsOpen === true || used.length === 0);
    const showOptions = !props.on && optionsOpen;
    const sourceRows = showOptions ? sources : sources.filter(source => props.failedSourceIds?.includes(source.id));
    const question = React.useRef<View>(null);
    const { asked } = props;
    const [openedFor, setOpenedFor] = React.useState(asked);
    if (asked !== openedFor) {
        setOpenedFor(asked);
        setOptionsOpen(true);
    }
    React.useEffect(() => {
        if (!asked) return;
        // The question itself takes the focus: its control still changes shape while it measures its room.
        const node = question.current as unknown as Partial<Pick<HTMLElement, 'scrollIntoView' | 'focus'>> | null;
        node?.scrollIntoView?.({ block: 'nearest' });
        node?.focus?.({ preventScroll: true });
    }, [asked]);
    const responder = props.responders.find(entry => entry.id === value.responderId) ?? null;
    const examples = props.examples.filter(example => used.some(source => source.id === example.sourceId));
    const places = value.atOnce ?? examples.length;
    const working = examples.slice(0, Math.min(places, MOST_CARDS));
    // Off, the next one shows what a limit means. On, nothing says which issue really waits.
    const waiting = props.on || places > MOST_CARDS ? undefined : examples[working.length];
    // A limit set in the Workflow editor stays a choice of its own.
    const amounts = [...new Set([...AT_ONCE, ...(value.atOnce === null ? [] : [value.atOnce])])].sort((a, b) => a - b);
    // The number is for every source together; a phone has no room to name them on the label's one line.
    const atOnce = used.length < 2 ? t('assignmentStart.atOnce')
        : phone || usedNames.length !== 2 ? t('assignmentStart.atOnceInAll') : t('assignmentStart.atOnceTogether', { names });

    return <View style={styles.form}>
        {props.problem ? <View testID="assignment-start.problem" style={styles.problem}>
            <Text variant="body" style={styles.warning}>{props.problem.sentence}</Text>
            {props.problem.repair ? <RoundButton testID="assignment-start.problem.repair" size="small" display="secondary" title={props.problem.repair.label} onPress={props.problem.repair.onPress} /> : null}
        </View> : null}
        {used.length === 0 && !props.on ? <Text variant="body" style={styles.none}>{sources.length === 0 ? t('assignmentStart.noSource') : t('assignmentStart.chooseSource')}</Text>
            : working.length > 0 ? <View accessible={false} style={styles.scene}>
                <View style={styles.cards}>
                    {working.map(example => <View key={example.id} style={styles.card}>
                        <View style={styles.line}>
                            {sources.find(source => source.id === example.sourceId)?.mark('inline')}
                            <Text variant="meta" style={styles.quiet} numberOfLines={1}>{example.label}</Text>
                        </View>
                        <Text variant="body" emphasis="semiBold" numberOfLines={2} style={styles.cardTitle}>{example.title}</Text>
                        <View style={styles.line}>
                            {responder?.mark}
                            <Text variant="meta" style={styles.quiet} numberOfLines={1}>{t('assignmentStart.worksOnIt')}</Text>
                        </View>
                    </View>)}
                </View>
                {waiting ? <View style={styles.queue}>
                    <View style={styles.queueNext}><Text variant="meta" style={styles.quiet} numberOfLines={1}>{t('assignmentStart.waits', { issue: waiting.label })}</Text></View>
                    <View style={styles.queueBehind} />
                </View> : null}
            </View> : null}
        {props.on ? null : <HappierFieldRow proportion="wideStart">
            <HappierField label={atOnce} theme={fieldTheme}>
                <HappierChoiceField<number> label={atOnce} theme={fieldTheme} testID="assignment-start.at-once" value={value.atOnce ?? NO_LIMIT} disabled={props.disabled}
                    options={[...amounts.map(amount => ({ value: amount, label: String(amount) })), ...(value.atOnce === null ? [{ value: NO_LIMIT, label: t('assignmentStart.noLimit') }] : [])]}
                    onChange={next => { if (typeof next === 'number') onChange({ atOnce: next === NO_LIMIT ? null : next }); }} />
            </HappierField>
            {props.responders.length === 0 ? null : <HappierField label={t('assignmentStart.with')} theme={fieldTheme}>
                <HappierChoiceField<string> label={t('assignmentStart.with')} theme={fieldTheme} testID="assignment-start.with" value={value.responderId ?? undefined} disabled={props.disabled}
                    options={props.responders.map(entry => ({ value: entry.id, label: entry.name }))}
                    onChange={next => { if (typeof next === 'string') onChange({ responderId: next }); }} />
            </HappierField>}
        </HappierFieldRow>}
        {sources.length === 0 || (props.on && sourceRows.length === 0) ? null : <View>
            {props.on ? null : <HappierDisclosureToggle testID="assignment-start.options" size="body" label={t('assignmentStart.options')} open={optionsOpen}
                onPress={() => setOptionsOpen(open => !open)} summary={optionsOpen ? undefined : [names, props.computer].filter(Boolean).join(', ')}
                caret={disclosure.renderCaret(optionsOpen)} focusColor={disclosure.focusColor}
                renderLabel={label => <Text variant="body" style={styles.optionsLabel}>{label}</Text>} />}
            {showOptions || sourceRows.length > 0 ? <View style={styles.options}>
                {showOptions && props.computer ? <View style={[styles.source, styles.fact]}>
                    <View style={styles.mark}><Icon name="desktop" size={ICON_SIZE.md} color={theme.colors.text.secondary} /></View>
                    <View style={styles.grow}>
                        <Text variant="reading">{t('assignmentStart.worksOn', { computer: props.computer })}</Text>
                        {props.checkout ? <Text testID="assignment-start.checkout" variant="meta" style={styles.quiet}>
                            {t(props.checkout === 'folder' ? 'assignmentStart.projectFolder' : 'assignmentStart.ownWorktree')}
                        </Text> : null}
                        {props.staysOn ? <Text testID="assignment-start.stays-on" variant="meta" style={styles.quiet}>{t('assignmentStart.staysOn')}</Text> : null}
                    </View>
                </View> : null}
                {showOptions && props.outgoing ? <View testID="assignment-start.outgoing" style={[styles.source, styles.fact]}>
                    <View style={styles.mark}><Icon name={props.outgoing.icon} size={ICON_SIZE.md} color={theme.colors.text.secondary} /></View>
                    <View style={styles.grow}>
                        <Text variant="reading">{props.outgoing.title}</Text>
                        {props.outgoing.note ? <Text variant="meta" style={styles.quiet}>{props.outgoing.note}</Text> : null}
                    </View>
                </View> : null}
                {sourceRows.map(source => <React.Fragment key={source.id}><View testID={`assignment-start.source.${source.id}`} style={styles.source}>
                    <View style={[styles.mark, !source.on || source.unavailable ? styles.dimmed : null]}>{source.mark('column')}</View>
                    <View style={styles.grow}>
                        <Text variant="reading" style={source.unavailable ? styles.quiet : null}>{t('assignmentStart.issuesIn', { place: source.place })}</Text>
                        <Text variant="meta" style={source.unavailable ? styles.warning : styles.quiet}>
                            {source.unavailable?.sentence ?? (source.you ? t(source.computerLogin ? 'assignmentStart.youAndComputer' : 'assignmentStart.you', { source: source.name, name: source.you }) : source.name)}
                        </Text>
                        {source.on && !source.unavailable && source.approvalNotice
                            ? <Text variant="meta" style={styles.quiet}>{source.approvalNotice}</Text> : null}
                        {source.unavailable?.repair ? <TextLinkButton testID={`assignment-start.source.${source.id}.repair`} size="meta"
                            label={source.unavailable.repair.label} disabled={props.disabled} onPress={source.unavailable.repair.onPress} /> : null}
                    </View>
                    {source.unavailable ? null : <Switch testID={`assignment-start.source.${source.id}.on`} value={source.on} disabled={props.disabled}
                        accessibilityLabel={`${source.name}, ${source.place}`} onValueChange={on => props.onSource(source.id, on)} />}
                </View>
                {source.question ? <View ref={source.id === firstQuestion ? question : undefined} tabIndex={-1} style={styles.question}>{source.question}</View> : null}
                </React.Fragment>)}
                {showOptions && props.onOpenWorkflow ? <View style={styles.link}><TextLinkButton testID="assignment-start.workflow" size="meta" label={t('boards.digest.openWorkflow')}
                    disabled={props.disabled} onPress={props.onOpenWorkflow} /></View> : null}
            </View> : null}
        </View>}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    form: { gap: theme.space.s24 },
    problem: { alignItems: 'center', gap: theme.space.s12 },
    none: { color: theme.colors.text.secondary, textAlign: 'center', paddingVertical: theme.space.s24 },
    quiet: { color: theme.colors.text.secondary, flexShrink: 1 },
    warning: { color: theme.colors.state.warning.textForeground },
    onlyYours: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 1 },
    grow: { flex: 1, minWidth: 0 },
    scene: { gap: theme.space.s10 },
    cards: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    card: { flexGrow: 1, flexBasis: '30%', minWidth: 140, gap: theme.space.s8, padding: theme.space.s12, borderRadius: theme.borderRadius.lg,
        borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    cardTitle: { flexGrow: 1 },
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    queue: { alignItems: 'center' },
    queueNext: { width: '62%', paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8, borderRadius: theme.borderRadius.md,
        borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base, zIndex: 1 },
    queueBehind: { width: '56%', height: theme.space.s8, marginTop: -1, borderWidth: 1, borderTopWidth: 0, borderColor: theme.colors.border.default,
        borderBottomLeftRadius: theme.borderRadius.md, borderBottomRightRadius: theme.borderRadius.md },
    // The rows stand under the word Options, past its caret.
    options: { paddingTop: theme.space.s8, paddingLeft: theme.space.s24 },
    optionsLabel: { ...Typography.default('medium'), color: theme.colors.text.primary, paddingRight: theme.space.s4 },
    source: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingVertical: theme.space.s8 },
    // A fact's icon stands beside its first line; a switch's row is centred.
    fact: { alignItems: 'flex-start' },
    // It belongs to the source above it, so it starts under that source's words.
    question: { paddingLeft: ICON_SIZE.md + theme.space.s12, paddingBottom: theme.space.s8 },
    link: { alignItems: 'flex-start', paddingTop: theme.space.s8 },
    mark: { width: ICON_SIZE.md, alignItems: 'center' },
    dimmed: { opacity: 0.5 },
}));
