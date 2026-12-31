import * as React from 'react';
import { View } from 'react-native';
import type { WorkflowProjectTargetV1, WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SessionAuthoringFieldSelectTrigger } from '@/components/sessions/authoring/controls/SessionAuthoringFieldSelectTrigger';
import { OutcomeRow } from '@/components/sessions/new/placement/SessionIsolationOutcomeLine';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { PageRowDensityProvider } from '@/components/ui/lists/useResolvedItemDensity';
import { Text } from '@/components/ui/text/Text';
import { BesideField, ScheduleRows, ThenRows } from '@/components/workflows/triggers/TriggerPopover';
import { TriggerRunsOnRow } from '@/components/workflows/triggers/TriggerRunsOnRow';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { RepeatDeck, type RepeatResultCard } from './RepeatDeck';
import { RepeatResultOptions, type RepeatResultFact } from './RepeatResultOptions';
import { describeDays, describeRepeatEdition, readRepeatWord } from './repeatDates';
import type { RepeatResultSource } from './repeatResultSources';
import type { RepeatResultForm, RepeatResultPeriod } from './repeatResult';

/** `ask`: before it is on. `on`: just turned on, the coming dates stand alone. `change`: on already, opened again. */
export type RepeatResultStep = 'ask' | 'on' | 'change';

/** One made now, from the days so far. Nothing is turned on by it. */
export type RepeatResultTrial =
    | Readonly<{ kind: 'making'; period: RepeatResultPeriod; onStop: () => void }>
    | Readonly<{ kind: 'made'; period: RepeatResultPeriod; result: RepeatResultCard | null; onOpen: () => void }>;

export type RepeatResultViewProps = Readonly<{
    step: RepeatResultStep;
    result: RepeatResultCard;
    form: RepeatResultForm;
    onChange: (form: RepeatResultForm) => void;
    onChangeWhen: (when: RepeatResultForm['when']) => void;
    /** The coming dates as the scheduler computed them, newest read first shown last. */
    dates: readonly number[];
    datesProblem: string | null;
    trial: RepeatResultTrial | null;
    onMakeNow: (() => void) | null;
    /** What one is made from, as the last Run recorded it: for the line and the marks on each sheet. */
    sources: readonly RepeatResultSource[];
    sessionTitle: string;
    /** Where the conversation itself works; null while this device doesn't know it, and then nothing else is offered. */
    chatProject: WorkflowProjectTargetV1 | null;
    machineName: string | null;
    /** Its next ones wait while that computer is off. */
    machineWaits: boolean;
    facts: readonly RepeatResultFact[];
    /** More of Options, when this Home can hold it (the limit). */
    limit?: React.ReactNode;
    limitText?: string | null;
    pending: 'save' | 'off' | null;
    /** What the last press was answered with. */
    problem?: string | null;
    /** What is still asked for. */
    status: string | null;
    canSave: boolean;
    onSave: () => void;
    onTurnOff: () => void;
    onStep: (step: RepeatResultStep) => void;
}>;

const NO_OPTIONS = Object.freeze([]);
const NO_INPUT_TEXT = Object.freeze({});
const ignore = () => {};

/** "One like this every month?" (lab agents-at-work, story 4): the real result, what comes behind it, and when. */
export function RepeatResultView(props: RepeatResultViewProps & CustomModalInjectedProps) {
    const { step, form, setChrome, onClose, onStep, onSave, onTurnOff, trial, pending, canSave, problem = null, status } = props;
    const phone = useViewportClass() === 'compact';
    const gutter = useFlowSheetGutterPx();
    const [selectedAt, select] = React.useState<number | null>(null);
    const word = readRepeatWord(form.when);
    const timezone = form.when.timezone ?? 'UTC';
    const editions = React.useMemo(() => props.dates.map(at => describeRepeatEdition(at, timezone, word === 'month')), [props.dates, timezone, word]);
    const next = editions[0];
    const shown = editions.find(edition => edition.at === selectedAt) ?? next;
    const made = trial?.kind === 'made' && trial.result ? trial : null;
    // Its days say more about an example than when it was made, which was just now.
    const example = React.useMemo(() => made?.result ? { ...made.result, fact: describeDays(made.period) } : null, [made]);
    const on = step === 'on';

    const title = on ? next ? t('repeatResult.nextComes', { date: next.fullDate }) : t(`repeatResult.isOn.${word}`)
        : step === 'change' ? t(`repeatResult.every.${word}`) : t(`repeatResult.ask.${word}`);
    const subtitle = on ? next ? next.about ? t('repeatResult.nextBodyAbout', { time: next.time, month: next.about }) : t('repeatResult.nextBody', { time: next.time }) : null
        : step === 'change' ? t('repeatResult.changeBody') : made ? t('repeatResult.exampleBody') : t('repeatResult.waiting');
    React.useEffect(() => {
        const lead = <OnlyYou />;
        setChrome?.({ kind: 'card', header: 'question', screenKey: on ? 'on' : 'form', title, subtitle,
            footer: on ? <ModalCardFooterActions lead={lead} note={null} phoneCancel
                cancel={{ testID: 'repeat-result.change', title: t('common.change'), onPress: () => onStep('change') }}>
                <RoundButton testID="repeat-result.done" title={t('common.done')} onPress={onClose} />
            </ModalCardFooterActions> : <ModalCardFooterActions lead={problem || status ? undefined : lead} status={problem ?? status} {...(problem ? { statusTone: 'danger' as const } : {})} phoneCancel statusTestID="repeat-result.status" note={null}
                cancel={step === 'change' ? { testID: 'repeat-result.turn-off', title: t('repeatResult.turnOff'), disabled: pending !== null, onPress: onTurnOff } : { onPress: onClose }}>
                <RoundButton testID="repeat-result.save" title={step === 'change' ? t('common.save') : t('repeatResult.turnOn')}
                    disabled={!canSave || pending !== null} loading={pending === 'save'} onPress={onSave} />
            </ModalCardFooterActions> });
    }, [setChrome, on, step, title, subtitle, problem, status, pending, canSave, onStep, onClose, onSave, onTurnOff]);

    return <View style={[styles.body, { paddingHorizontal: gutter }]}>
        <RepeatDeck testID="repeat-result.deck" phone={phone} result={props.result} example={example} making={trial?.kind === 'making'}
            editions={editions} sources={props.sources} left={on} selectedAt={selectedAt} onSelect={select} />
        {on ? null : <>
            <DeckLine {...props} edition={shown} />
            {/* The rows stand on the window's own text edge, close together: seven of them are one short form. */}
            <ListPresentationProvider value="page" pageInsets="contained"><PageRowDensityProvider value="compact">
                <ItemGroup surface="none" constrainToContentWidth={false}>
                    <ScheduleRows testID="repeat-result.when" when={form.when} recurringOnly fieldsBeside preview={null}
                        onChange={(when) => { if (when.kind === 'schedule') props.onChangeWhen(when); }} />
                    <Item testID="repeat-result.then" mode="info" title={t('workflows.triggers.then.label')} detail={t('workflows.triggers.then.sendPrompt')} showChevron={false} />
                    <ThenRows testID="repeat-result.then" scope="session" then={form.then}
                        onChange={(then) => { if (then.kind === 'sendPrompt') props.onChange({ ...form, then }); }}
                        workflowOptions={NO_OPTIONS} sendToOptions={null} sendToFailure={null} machineId={null} serverId={null} directory={null}
                        workflowFields={NO_OPTIONS} nextRunAt={next?.at ?? null} rawInputText={NO_INPUT_TEXT} onChangeInputText={ignore} onChangeInputValue={ignore}
                        pending={pending !== null} />
                    <Item testID="repeat-result.session" mode="info" title={t('workflows.triggers.then.session')} detail={props.sessionTitle} showChevron={false} />
                    <RunsOn {...props} />
                    {props.machineName && props.machineWaits ? <View style={styles.onlyWhile}><OutcomeRow testID="repeat-result.only-while" glyph="laptop" link={null}
                        text={t('repeatResult.onlyWhile', { computer: props.machineName })} /></View> : null}
                </ItemGroup>
            </PageRowDensityProvider></ListPresentationProvider>
            <RepeatResultOptions sources={props.sources} testID="repeat-result" facts={props.facts} more={props.limit} moreSummary={props.limitText ?? null} />
        </>}
    </View>;
}

/** The chat's own computer, or another of the person's: then its folder is asked for too. What it brings back comes to the chat all the same. */
function RunsOn({ form, chatProject, machineName, onChange }: RepeatResultViewProps) {
    const place = form.project ?? chatProject;
    // On the chat's own computer they are made where the chat is.
    const choose = (next: WorkflowRunsOnTargetV1) => onChange({ ...form, project: next.machineId === chatProject?.machineId ? null : next });
    if (place === null) return machineName ? <Item testID="repeat-result.runs-on" mode="info" title={t('workflows.triggers.editor.runsOn')} detail={machineName} showChevron={false} /> : null;
    return <TriggerRunsOnRow testID="repeat-result.runs-on" presentation="sentence" waitsForOwnComputer scheduledRuns description="" target={place} onChange={choose}
        renderChip={({ field, title, value, placeholder, ...trigger }) => field === 'folder' && form.project === null ? null
            : <BesideField testID={field === 'machine' ? 'repeat-result.runs-on' : 'repeat-result.folder'} title={field === 'machine' ? t('workflows.triggers.editor.runsOn') : title}>
                <SessionAuthoringFieldSelectTrigger {...trigger} title={title} label={value ?? placeholder} span="column" />
            </BesideField>} />;
}

/** Nobody else gets what these windows make: it stands beside their answer. */
export function OnlyYou() {
    const { theme } = useUnistyles();
    return <View style={styles.only}>
        <Icon name="lock" size={15} color={theme.colors.text.secondary} />
        <Text variant="body" style={styles.quiet}>{t('repeatResult.onlyYou')}</Text>
    </View>;
}

/** What the card in question is, and the one thing to do about it. */
function DeckLine(props: RepeatResultViewProps & Readonly<{ edition: ReturnType<typeof describeRepeatEdition> | undefined }>) {
    const { trial, edition } = props;
    const words = trial?.kind === 'making' ? t('repeatResult.makingAbout', { days: describeDays(trial.period) })
        : trial?.kind === 'made' ? trial.result ? t('repeatResult.exampleAbout', { days: describeDays(trial.period) }) : t('repeatResult.madeNothing')
            : props.datesProblem ?? (edition ? t('repeatResult.dateLine', { date: edition.date, month: edition.about, sources: props.sources.length ? joinList(props.sources.map(source => source.name)) : null }) : ' ');
    const action = trial?.kind === 'making' ? { id: 'stop', title: t('common.stop'), onPress: trial.onStop }
        : trial?.kind === 'made' ? { id: 'open-made', title: t('repeatResult.openIt'), onPress: trial.onOpen }
            : props.onMakeNow ? { id: 'make', title: t('repeatResult.makeNow'), onPress: props.onMakeNow } : null;
    return <View style={styles.line}>
        <Text testID="repeat-result.line" variant="body" style={[styles.quiet, styles.words]} accessibilityLiveRegion="polite">{words}</Text>
        {action ? <View style={styles.lineAction}>
            <RoundButton testID={`repeat-result.${action.id}`} size="small" display="ghost" title={action.title} textStyle={styles.lineActionText} onPress={action.onPress} />
        </View> : null}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    // The cards' shadows and the front card's lift need room inside the scrolling body.
    body: { paddingTop: theme.space.s4, paddingBottom: theme.space.s12 },
    quiet: { color: theme.colors.text.secondary },
    words: { flex: 1, minWidth: 0 },
    // It belongs to the row above it, not to Options below.
    onlyWhile: { paddingBottom: theme.space.s20 },
    only: { flexDirection: 'row', alignItems: 'center', gap: 7 },
    line: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12, minHeight: 28, marginTop: theme.space.s16 },
    lineAction: { marginTop: -7, marginRight: -theme.space.s12 },
    lineActionText: { color: theme.colors.text.primary },
}));
