import * as React from 'react';
import { View, useWindowDimensions } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useRepeatResultStart } from './useRepeatResultStart';
import { readDeviceTimeZone } from '@/components/workflows/triggers/sessionTriggerForm';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { REPEAT_SHEET_WIDTH, type RepeatResultCard } from './RepeatDeck';
import { RepeatResultOptions, useRepeatResultFacts, type RepeatResultFact } from './RepeatResultOptions';
import { useRepeatChatProject, useRepeatSessionReader } from './RepeatResultSheet';
import { OnlyYou } from './RepeatResultView';
import { SourceMarks } from './SourceMarks';
import type { RepeatResultSource } from './repeatResultSources';
import { useRepeatMadeMonths, useRepeatResultOrigin } from './useRepeatResultOrigin';
import { monthName, offeredMonths, readTitledMonth } from './repeatDates';
import { createRepeatResultForm, followRepeatResultSchedule, readRepeatResultForm, readRepeatResultPeriod, readWholeRepeatResultMonth, type RepeatResultSchedule } from './repeatResult';
import { describeRepeatResultCard } from './repeatResultCard';

/** A year back is what the menu names; the two newest free ones stand on the cards. */
const MONTHS_BACK = 12;

type SheetProps = Readonly<{ row: ReturnedResultRow; sessionId: string; schedule: RepeatResultSchedule | null }>;

export function showResultMonthSheet(props: SheetProps): void {
    Modal.show({
        component: ResultMonthSheet,
        webPlacement: 'top',
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md' }, testID: 'result-month' },
        props,
    });
}

/** Another month of the same work: an ordinary Run in the conversation that made this one. */
function ResultMonthSheet(props: SheetProps & CustomModalInjectedProps) {
    const { row, sessionId, schedule, onClose } = props;
    const readSession = useRepeatSessionReader(row.serverId, sessionId);
    const { coveredMonth, sources, prompt, runId } = useRepeatResultOrigin(row, readSession);
    const navigateToSession = useNavigateToSession();
    const [held] = React.useState(() => {
        const monthly = createRepeatResultForm({ result: row, session: readSession(), timezone: readDeviceTimeZone() ?? 'UTC' });
        const saved = schedule ? readRepeatResultForm(schedule) : null;
        // One that comes every day or week takes no month by itself; this one asks for one.
        return saved ? followRepeatResultSchedule(saved, { ...monthly.when, timezone: saved.when.timezone }) : monthly;
    });
    const form = React.useMemo(() => held.then.kind !== 'sendPrompt' || held.then.prompt || !prompt ? held : { ...held, then: { ...held.then, prompt } }, [held, prompt]);
    const { facts } = useRepeatResultFacts(row.serverId, sessionId, held.project);
    const made = useRepeatMadeMonths(readSession, runId);
    const timeZone = form.when.timezone ?? 'UTC';
    // Its own dates say which month it is about; one somebody only asked for in words says it in its title, or not at all.
    const covered = React.useMemo(() => coveredMonth ?? readTitledMonth(row.artifact.title ?? '', row.artifact.createdAt, timeZone), [coveredMonth, row.artifact, timeZone]);
    const months = React.useMemo(() => offeredMonths({ covered, made, at: Date.now(), timeZone, count: MONTHS_BACK }), [covered, made, timeZone]);
    const result = React.useMemo(() => describeRepeatResultCard(row, Date.now()), [row]);
    const review = useRepeatResultStart({ row, sessionId, form, surface: 'month' });
    const make = React.useCallback((month: string) => {
        void review.confirm(readRepeatResultPeriod({ month })).then(admitted => {
            if (!admitted) return;
            onClose();
            void navigateToSession(sessionId, { serverId: row.serverId });
        });
    }, [navigateToSession, onClose, review.confirm, row.serverId, sessionId]);
    const retainedMonth = readWholeRepeatResultMonth(review.retainedPeriod);
    return <ResultMonthView {...props} result={result} covered={covered} sources={sources} months={months} facts={facts}
        making={review.pending} retainedMonth={retainedMonth} problem={review.refusal?.message ?? null}
        status={review.canConfirm ? null : t('repeatResult.needsPrompt')} canMake={review.canConfirm} onMake={make} />;
}

/** The widest month names of our languages take this much of their font size per letter; the tick beside them stays clear. */
const LETTER_WIDTH = 0.61;
const TICK_ROOM = 38;

const NO_FACTS: readonly RepeatResultFact[] = Object.freeze([]);

/** "Which month?" (lab agents-at-work, story 4): the free months as empty papers beside the one that is here. */
export function ResultMonthView(props: Readonly<{
    result: RepeatResultCard;
    /** The month this result is about, when it says one. Else the last complete months stand here and none is chosen yet. */
    covered: string | null;
    /** Free months, newest first. */
    months: readonly string[];
    sources?: readonly RepeatResultSource[];
    facts?: readonly RepeatResultFact[];
    making: boolean;
    /** The month this admission already sent. */
    retainedMonth?: string | null;
    /** What pressing Make was answered with. */
    problem?: string | null;
    status: string | null;
    canMake: boolean;
    onMake: (month: string) => void;
}> & CustomModalInjectedProps) {
    const { months, making, problem = null, status, canMake, onMake, setChrome, onClose } = props;
    const { theme } = useUnistyles();
    const phone = useViewportClass() === 'compact';
    const gutter = useFlowSheetGutterPx();
    const window = useWindowDimensions();
    const [picked, choose] = React.useState<string | null>(null);
    // The month of the one that is here may be read a moment later; it is never the one being offered. While that month isn't known, the person chooses.
    const chosen = props.retainedMonth ?? (picked && months.includes(picked) ? picked : props.covered ? months[0]! : null);
    const [earlier, setEarlier] = React.useState(false);
    const [first, second] = [months[0]!, months[1]!];
    // The month taken from the menu stands on the older card.
    const shown = chosen === null || chosen === first || chosen === second ? [second, first] : [chosen, first];
    const title = t('repeatResult.whichMonth');
    const make = chosen ? t('repeatResult.makeMonth', { month: monthName(`${chosen}-01`) }) : t('repeatResult.makeNow');
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', title, subtitle: t('repeatResult.whichMonthBody'),
            footer: <ModalCardFooterActions lead={problem || status ? undefined : <OnlyYou />} status={problem ?? status} {...(problem ? { statusTone: 'danger' as const } : {})} phoneCancel statusTestID="result-month.status" note={null} cancel={{ onPress: onClose }}>
                <RoundButton testID="result-month.make" title={make} disabled={making || !canMake || chosen === null} loading={making} onPress={() => { if (chosen) onMake(chosen); }} />
            </ModalCardFooterActions> });
    }, [canMake, chosen, make, making, onClose, onMake, problem, setChrome, status, title]);
    const gap = phone ? 10 : 16;
    const cardWidth = ((phone ? window.width : Math.min(REPEAT_SHEET_WIDTH, window.width)) - 2 * gutter - 2 * gap) / 3;
    const longest = Math.max(...shown.map(month => monthName(`${month}-01`).length));
    const room = cardWidth - (phone ? 20 : 16 + TICK_ROOM);
    const name = { fontSize: Math.min(phone ? 16 : 24, Math.floor(room / (longest * LETTER_WIDTH))) };
    // A title takes two lines where a month's name takes one; the picture gives up that line.
    const picture = { width: Math.round(cardWidth) - 2, height: Math.round((cardWidth - 2) * 236 / 320) - (props.covered ? 0 : 20) };
    return <View style={[styles.body, { paddingHorizontal: gutter }]}>
        <View style={[styles.months, { gap }]} accessibilityRole="radiogroup" accessibilityLabel={title}>
            {shown.map(month => <View key={month === first ? 'newest' : 'older'} style={[styles.place, chosen === month ? styles.lifted : null]}>
                <HappierPressable testID={`result-month.${month}`} accessibilityRole="radio" accessibilityLabel={monthName(`${month}-01`, true)}
                    checked={chosen === month} disabled={props.retainedMonth != null} onPress={() => choose(month)}
                    style={[styles.card, phone ? styles.cardPhone : null, chosen === month ? styles.chosen : null, chosen === month && phone ? styles.chosenPhone : null]}>
                    <Text variant="heading" numberOfLines={1} style={[phone ? styles.monthPhone : styles.month, name]}>{monthName(`${month}-01`)}</Text>
                    <Text variant="label" emphasis="regular">{month.slice(0, 4)}</Text>
                    <View style={styles.marks}><SourceMarks sources={props.sources} /></View>
                </HappierPressable>
                {chosen === month ? <View pointerEvents="none" style={[styles.tick, phone ? styles.tickPhone : null]}>
                    <Icon name="check" size={13} color={theme.colors.surface.base} />
                </View> : null}
            </View>)}
            <View style={styles.place}>
                <View testID="result-month.have" style={[styles.have, phone ? styles.havePhone : null]}>
                    <View style={[styles.picture, picture]} aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" pointerEvents="none">{props.result.picture(picture)}</View>
                    <View style={[styles.caption, phone ? styles.captionPhone : null]}>
                        <Text variant={phone ? 'meta' : 'label'} emphasis="semiBold" numberOfLines={props.covered ? 1 : 2}>{props.covered ? monthName(`${props.covered}-01`) : props.result.title}</Text>
                        <Text variant="meta" numberOfLines={2} style={styles.quiet}>{t('repeatResult.haveIt')}</Text>
                    </View>
                </View>
            </View>
        </View>
        <RepeatResultOptions sources={props.sources} testID="result-month" facts={props.facts ?? NO_FACTS} more={<View style={styles.earlier}>
            <DropdownMenu testID="result-month.earlier-menu" open={earlier} onOpenChange={setEarlier} selectedId={chosen ?? undefined} matchTriggerWidth={false}
                items={months.slice(2).map(month => ({ id: month, title: monthName(`${month}-01`, true) }))}
                onSelect={(month) => { setEarlier(false); choose(month); }}
                trigger={({ toggle }) => <RoundButton testID="result-month.earlier" size="small" display="secondary" title={t('repeatResult.earlierMonth')}
                    disabled={props.retainedMonth != null} onPress={toggle} />} />
        </View>} />
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    // The chosen card's lift and tick need room inside the scrolling body.
    body: { paddingTop: theme.space.s12, paddingBottom: theme.space.s12 },
    months: { flexDirection: 'row', paddingBottom: 10 },
    place: { flex: 1, minWidth: 0 },
    marks: { flex: 1, justifyContent: 'flex-end' },
    lifted: { transform: [{ translateY: -3 }] },
    card: {
        height: 176, padding: 16, borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.default,
        backgroundColor: theme.dark ? theme.colors.surface.elevated : theme.colors.surface.base, ...shadowLevelStyle(theme.colors.shadowLevels[3]),
    },
    cardPhone: { height: 150, paddingVertical: 12, paddingHorizontal: 10 },
    // One point more of border keeps the words where they stood.
    chosen: { borderWidth: 2, margin: -1, height: 178, borderColor: theme.colors.text.primary },
    chosenPhone: { height: 152 },
    month: { fontSize: 24, lineHeight: 30, letterSpacing: -0.5 },
    monthPhone: { fontSize: 16, lineHeight: 22, letterSpacing: -0.3 },
    tick: {
        position: 'absolute', top: 12, right: 12, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center',
        backgroundColor: theme.colors.text.primary,
    },
    tickPhone: { top: -8, right: -5 },
    have: {
        height: 176, overflow: 'hidden', borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.default,
        backgroundColor: theme.dark ? theme.colors.surface.elevated : theme.colors.surface.base, ...shadowLevelStyle(theme.colors.shadowLevels[4]),
    },
    havePhone: { height: 150 },
    picture: { overflow: 'hidden', opacity: 0.6 },
    caption: { flex: 1, paddingHorizontal: 14, paddingTop: 9, borderTopWidth: 1, borderTopColor: theme.colors.border.default },
    captionPhone: { paddingHorizontal: 10, paddingTop: 8 },
    quiet: { color: theme.colors.text.secondary },
    earlier: { alignItems: 'flex-start' },
}));
