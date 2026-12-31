import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { PageRowDensityProvider } from '@/components/ui/lists/useResolvedItemDensity';
import { Text } from '@/components/ui/text/Text';
import { OnlyYou } from '@/components/workflows/repeat/RepeatResultView';
import { BesideSelect, ScheduleRows } from '@/components/workflows/triggers/TriggerPopover';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { describeRepeatEdition } from '@/components/workflows/repeat/repeatDates';
import { WaysLook } from './WaysLook';
import { WaysMap, type WaysPlace } from './WaysMap';
import type { WaysWhen } from './waysToHelpSchedule';
import { wayQuestion } from './wayToHelp';
import { WayToHelpCard, type WayToHelpCardProps } from './WayToHelpCard';

/** `ask`: nothing was read. `looking`: once, now. Then one of: something to do, nothing new, or it couldn't look. */
export type WaysToHelpStep =
    | Readonly<{ kind: 'ask' }>
    | Readonly<{ kind: 'looking'; onStop: (() => void) | null }>
    | Readonly<{ kind: 'found'; card: Omit<WayToHelpCardProps, 'testID' | 'titled'> }>
    | Readonly<{ kind: 'nothing'; why: 'unchanged' | 'no_work'; onAgain: (() => void) | null }>
    /** The same places, looked at again by themselves. `next`: the first time that comes. */
    | Readonly<{ kind: 'when'; when: WaysWhen; on: boolean; next: number | null; pending: 'save' | 'off' | null; onChangeWhen: (when: WaysWhen) => void;
        onSave: (() => void) | null; onTurnOff: (() => void) | null; onBack: (() => void) | null }>
    | Readonly<{ kind: 'failed'; message: string; retry: Readonly<{ title: string; onPress: () => void }> | null }>;

export type WaysWork = Readonly<{ sessionId: string; title: string; items: readonly Readonly<{ id: string; title: string }>[]; selectedId: string; onSelect: (id: string) => void }>;

export type WaysToHelpViewProps = Readonly<{
    step: WaysToHelpStep;
    /** Who looks: the Bot's name, or Happier for an ordinary Session. */
    name: string;
    face: React.ReactNode;
    places: readonly WaysPlace[];
    /** Opens the choice of further Sessions. */
    onMoreSessions: (() => void) | null;
    /** The chosen Sessions with more than one open work: which it looks at in each. */
    work: readonly WaysWork[];
    onTry: (() => void) | null;
    onSchedule: (() => void) | null;
    /** Why the last press didn't start. */
    problem: string | null;
}>;

const TEST_ID = 'ways-to-help';

/** "Where may I look?" (lab agents-at-work, story 5): the places it may read, one look, and the one thing it found. */
export function WaysToHelpView(props: WaysToHelpViewProps & CustomModalInjectedProps) {
    const { step, name, places, setChrome, onClose, onTry, onSchedule, problem } = props;
    const { theme } = useUnistyles();
    const phone = useViewportClass() === 'compact';
    const gutter = useFlowSheetGutterPx();
    const looked = joinList(places.filter(place => place.chosen && place.read !== 'refused').map(place => place.said ?? place.name));
    const when = step.kind === 'when' ? step : null;
    // Its answers read the newest choice, so choosing a day doesn't draw the frame again.
    const latest = React.useRef(when);
    latest.current = when;
    const { on = false, pending = null } = when ?? {};
    const [canSave, canTurnOff, canGoBack] = [Boolean(when?.onSave), Boolean(when?.onTurnOff), Boolean(when?.onBack)];
    const title = when ? t('waysToHelp.when') : step.kind === 'ask' ? t('waysToHelp.where') : step.kind === 'looking' ? t('waysToHelp.looking')
        : step.kind === 'found' ? wayQuestion(step.card.way) : step.kind === 'nothing' ? t('waysToHelp.nothing') : t('waysToHelp.failed');
    const subtitle = when ? t('waysToHelp.whenBody') : step.kind === 'ask' ? t('waysToHelp.whereBody', { name }) : step.kind === 'looking' ? t('waysToHelp.lookingBody')
        : step.kind === 'found' ? t('waysToHelp.lookedIn', { sources: looked })
            : step.kind === 'nothing' ? t(`waysToHelp.nothingBody.${step.why}`, { sources: looked }) : step.kind === 'failed' ? step.message : '';
    const stop = step.kind === 'looking' ? step.onStop : null;
    const again = step.kind === 'nothing' ? step.onAgain : null;
    const retry = step.kind === 'failed' ? step.retry : null;
    React.useEffect(() => {
        const schedule = onSchedule ? <RoundButton testID={`${TEST_ID}.schedule`} display="secondary" title={t('waysToHelp.schedule')} onPress={onSchedule} /> : null;
        const footer = step.kind === 'when' ? <ModalCardFooterActions note={null} phoneCancel statusTestID={`${TEST_ID}.status`} lead={problem ? undefined : <OnlyReads />}
            status={problem} {...(problem ? { statusTone: 'danger' as const } : {})}
            cancel={on ? { testID: `${TEST_ID}.turn-off`, title: t('repeatResult.turnOff'), disabled: pending !== null || !canTurnOff, onPress: () => latest.current?.onTurnOff?.() }
                : canGoBack ? { testID: `${TEST_ID}.back`, title: t('common.back'), onPress: () => latest.current?.onBack?.() } : { onPress: onClose }}>
            <RoundButton testID={`${TEST_ID}.save`} title={on ? t('common.save') : t('repeatResult.turnOn')} loading={pending === 'save'}
                disabled={!canSave || pending !== null} onPress={() => latest.current?.onSave?.()} />
        </ModalCardFooterActions>
            : step.kind === 'ask' ? <ModalCardFooterActions note={null} phoneCancel statusTestID={`${TEST_ID}.status`} lead={problem ? undefined : <OnlyReads />}
            status={problem} {...(problem ? { statusTone: 'danger' as const } : {})} cancel={{ onPress: onClose }}>
            {schedule}
            <RoundButton testID={`${TEST_ID}.try`} title={t('waysToHelp.tryOnce')} disabled={!onTry} onPress={() => onTry?.()} />
        </ModalCardFooterActions>
            : step.kind === 'looking' ? <ModalCardFooterActions note={null} phoneCancel lead={<OnlyReads />}
                cancel={{ testID: `${TEST_ID}.stop`, title: t('common.stop'), disabled: !stop, onPress: () => stop?.() }} />
                : step.kind === 'found' ? <ModalCardFooterActions note={null} phoneCancel lead={<OnlyYou />} cancel={{ title: t('common.close'), onPress: onClose }}>{schedule}</ModalCardFooterActions>
                    : step.kind === 'nothing' ? <ModalCardFooterActions note={null} phoneCancel cancel={{ title: t('common.close'), onPress: onClose }}>
                        {schedule}
                        <RoundButton testID={`${TEST_ID}.again`} title={t('waysToHelp.again')} disabled={!again} onPress={() => again?.()} />
                    </ModalCardFooterActions>
                        : <ModalCardFooterActions note={null} phoneCancel cancel={{ title: t('common.close'), onPress: onClose }}>
                            {retry ? <RoundButton testID={`${TEST_ID}.retry`} title={retry.title} onPress={retry.onPress} /> : null}
                        </ModalCardFooterActions>;
        setChrome?.({ kind: 'card', header: 'question', screenKey: step.kind === 'looking' ? 'ask' : step.kind, title, subtitle, footer });
    }, [setChrome, step.kind, on, pending, canSave, canTurnOff, canGoBack, title, subtitle, problem, onTry, onSchedule, onClose, stop, again, retry]);

    const unread = step.kind === 'nothing' || step.kind === 'found' ? places.filter(place => place.read === 'refused' || place.read === 'partial') : [];
    return <View style={[styles.body, { paddingHorizontal: gutter }]}>
        {step.kind === 'found' ? <WayToHelpCard {...step.card} testID={`${TEST_ID}.card`} titled /> : <>
            <WaysMap testID={`${TEST_ID}.place`} face={props.face} places={places} phone={phone}
                {...(props.onMoreSessions && (when || step.kind === 'ask') ? { more: { title: t('waysToHelp.moreSessions'), onPress: props.onMoreSessions } } : {})} />
            {when || step.kind === 'ask' && props.work.length > 0 ? <ListPresentationProvider value="page" pageInsets="contained"><PageRowDensityProvider value="compact">
                <ItemGroup surface="none" constrainToContentWidth={false}>
                    {props.work.map(({ sessionId, title: label, items, selectedId, onSelect }) => <BesideSelect key={sessionId} testID={`${TEST_ID}.work.${sessionId}`} title={label} items={items} selectedId={selectedId} onSelect={onSelect} />)}
                    {when ? <ScheduleRows testID={`${TEST_ID}.when`} when={when.when} recurringOnly fieldsBeside preview={null}
                        onChange={(next) => { if (next.kind === 'schedule') when.onChangeWhen(next); }} /> : null}
                </ItemGroup>
            </PageRowDensityProvider></ListPresentationProvider> : null}
            {when?.next != null ? <WaysLook testID={`${TEST_ID}.next`} atMs={when.next} timeZone={when.when.timezone} title={t('waysToHelp.nextLook')} coming
                time={describeRepeatEdition(when.next, when.when.timezone ?? 'UTC', false).weekdayTime} /> : null}
        </>}
        {/* Each place that wasn't read says so for itself; whatever the others gave still counts. Why stands on its row while the rows are there. */}
        {unread.map(place => <View key={place.id} testID={`${TEST_ID}.unread.${place.id}`} style={styles.unread}>
            <Icon name="warning-circle" size={18} color={theme.colors.state.attention.foreground} />
            <Text variant="body" style={[styles.quiet, styles.unreadWords]}>{[t(place.read === 'partial' ? 'waysToHelp.readPartly' : 'waysToHelp.notRead', { source: place.said ?? place.name }), step.kind === 'found' ? place.reason : null].filter(Boolean).join(' ')}</Text>
        </View>)}
    </View>;
}

/** Looking changes nothing: it stands beside the answer. */
function OnlyReads() {
    const { theme } = useUnistyles();
    return <View style={styles.only}>
        <Icon name="eye" size={16} color={theme.colors.text.secondary} />
        <Text variant="body" style={styles.quiet}>{t('waysToHelp.onlyReads')}</Text>
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    body: { paddingTop: theme.space.s4, paddingBottom: theme.space.s12, gap: theme.space.s12 },
    only: { flexDirection: 'row', alignItems: 'center', gap: 7 },
    unread: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    unreadWords: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
}));
