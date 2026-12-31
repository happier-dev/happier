import * as React from 'react';
import { View } from 'react-native';
import type { WorkflowProjectTargetV1, WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SessionAuthoringFieldSelectTrigger } from '@/components/sessions/authoring/controls/SessionAuthoringFieldSelectTrigger';
import { OutcomeRow } from '@/components/sessions/new/placement/SessionIsolationOutcomeLine';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { PageRowDensityProvider } from '@/components/ui/lists/useResolvedItemDensity';
import { Text } from '@/components/ui/text/Text';
import { BesideField, BesideSelect, RunsInRows, ScheduleRows, ThenRows } from '@/components/workflows/triggers/TriggerPopover';
import { TriggerRunsOnRow } from '@/components/workflows/triggers/TriggerRunsOnRow';
import { createDefaultThen, projectSessionTriggerWorkflowInputFields, TRIGGER_THEN_KINDS } from '@/components/workflows/triggers/sessionTriggerForm';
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
import { useNotifyMeChannelOptions, useTriggerThenOptions, useTriggerWorkflowDefinition } from '@/components/workflows/triggers/useTriggerThenOptions';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { REPEAT_RESULT_REACH, type RepeatResultForm, type RepeatResultPeriod } from './repeatResult';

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
    /** The conversation the result belongs to. */
    sessionId: string;
    serverId?: string;
    sessionTitle: string;
    /** Where the conversation itself works; null while this device doesn't know it, and then nothing else is offered. */
    chatProject: WorkflowProjectTargetV1 | null;
    machineName: string | null;
    /** One can also be made on a cloud computer: only where this Home would really do it. `chosen`: it is; `other` is the computer to go back to. */
    cloud?: Readonly<{ price: string | null; chosen: boolean; other: string; onSwitch: () => void }> | null;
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
    const workflowRef = !on && form.then.kind === 'runWorkflow' ? form.then.ref : null;
    const { workflowOptions } = useTriggerThenOptions({ libraryEnabled: !on && form.then.kind === 'runWorkflow' });
    const workflow = useTriggerWorkflowDefinition(workflowRef, !on && form.then.kind === 'runWorkflow');
    const notifyChannels = useNotifyMeChannelOptions(!on && form.then.kind === 'notifyMe');
    const [rawInputText, setRawInputText] = React.useState<Readonly<Record<string, string>>>({});
    const workflowFields = form.then.kind === 'runWorkflow' && workflow.definition ? projectSessionTriggerWorkflowInputFields({
        when: form.when, inputs: workflow.definition.inputs, definition: workflow.definition,
        values: form.then.inputs, rawTextValues: rawInputText,
        ...(props.serverId ? { originSession: { serverId: props.serverId, sessionId: props.sessionId } } : {}),
    }) : [];
    const changeThen = (then: Parameters<typeof ThenRows>[0]['then']) => {
        if (then.kind === 'kept') return;
        if (then.kind !== form.then.kind || (then.kind === 'runWorkflow' && form.then.kind === 'runWorkflow' && then.ref !== form.then.ref)) {
            setRawInputText({});
        }
        props.onChange({ ...form, then });
    };
    const changeInput = (name: string, value: JsonValue | undefined) => {
        if (form.then.kind !== 'runWorkflow') return;
        const inputs = { ...form.then.inputs };
        if (value === undefined) delete inputs[name]; else inputs[name] = value;
        changeThen({ ...form.then, inputs });
    };
    const place = form.project ?? props.chatProject;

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
                    <BesideSelect testID="repeat-result.then" title={t('workflows.triggers.then.label')} selectedId={form.then.kind} onSelect={(id) => {
                            const choice = TRIGGER_THEN_KINDS.find(candidate => candidate === id);
                            if (choice && choice !== form.then.kind) changeThen(createDefaultThen(choice));
                        }}
                        items={TRIGGER_THEN_KINDS.filter(kind => REPEAT_RESULT_REACH.then.includes(kind)).map(kind => ({ id: kind, title: t(`workflows.triggers.then.${kind}`) }))} />
                    <ThenRows testID="repeat-result.then" scope="session" then={form.then}
                        onChange={changeThen}
                        workflowOptions={workflowOptions} sendToOptions={notifyChannels.result?.kind === 'ready' ? notifyChannels.result.options : null} sendToFailure={null}
                        machineId={place?.machineId ?? null} serverId={props.serverId ?? null} directory={place?.directory ?? null}
                        workflowFields={workflowFields} nextRunAt={next?.at ?? null} rawInputText={rawInputText}
                        onChangeInputText={(name, text) => setRawInputText(current => ({ ...current, [name]: text }))} onChangeInputValue={changeInput}
                        pending={pending !== null} />
                    <RunsIn {...props} />
                    <RunsOn {...props} />
                    <WhenItCanStart {...props} phone={phone} />
                </ItemGroup>
            </PageRowDensityProvider></ListPresentationProvider>
            <RepeatResultOptions sources={props.sources} testID="repeat-result" facts={props.facts} more={props.limit} moreSummary={props.limitText ?? null} />
        </>}
    </View>;
}

/** In the chat itself, which lives on its own computer, or a new Session each time, there or elsewhere. */
function RunsIn({ form, chatProject, sessionId, serverId, sessionTitle, onChange }: RepeatResultViewProps) {
    if (form.then.kind !== 'sendPrompt') return null;
    const then = form.then;
    const own = { sessionId, machineId: chatProject?.machineId ?? '', title: sessionTitle, others: REPEAT_RESULT_REACH.otherSessions };
    // Without the chat's place there is nowhere to begin a new one yet.
    const kinds = REPEAT_RESULT_REACH.runsIn.filter(kind => kind !== 'newSession' || (form.project ?? chatProject) !== null);
    return <RunsInRows testID="repeat-result" fieldsBeside kinds={kinds} ownSession={own} machineId={null} serverId={serverId ?? null}
        runsIn={then.runsIn ?? (form.project === null ? { kind: 'session', sessionId, machineId: own.machineId } : { kind: 'newSession' })}
        onChange={(next) => {
            const ownSession = next.kind === 'session' && next.sessionId === sessionId;
            onChange({ ...form, project: ownSession ? null : form.project, then: { ...then, runsIn: next } });
        }} />;
}

/** The chat's own computer, or another of the person's: then its folder is asked for too. What it brings back comes to the chat all the same. */
function RunsOn({ form, chatProject, machineName, onChange }: RepeatResultViewProps) {
    const place = form.project ?? chatProject;
    // Back on the chat's own computer they are made in the chat again.
    const choose = (next: WorkflowRunsOnTargetV1) => {
        const ownMachine = next.machineId === chatProject?.machineId;
        const project = ownMachine ? form.project?.machineId === next.machineId ? form.project : null : next;
        const then = form.then.kind !== 'sendPrompt' || form.then.runsIn?.kind === 'backgroundRun' ? form.then
            : { ...form.then, runsIn: ownMachine ? undefined : { kind: 'newSession' } as const };
        onChange({ ...form, project, then });
    };
    if (place === null) return machineName ? <Item testID="repeat-result.runs-on" mode="info" title={t('workflows.triggers.editor.runsOn')} detail={machineName} showChevron={false} /> : null;
    return <TriggerRunsOnRow testID="repeat-result.runs-on" presentation="sentence" waitsForOwnComputer scheduledRuns description="" target={place} onChange={choose}
        renderChip={({ field, title, value, placeholder, ...trigger }) => field === 'folder' && place.machineId === chatProject?.machineId ? null
            : <BesideField testID={field === 'machine' ? 'repeat-result.runs-on' : 'repeat-result.folder'} title={field === 'machine' ? t('workflows.triggers.editor.runsOn') : title}>
                <SessionAuthoringFieldSelectTrigger {...trigger} title={title} label={value ?? placeholder} span="column" />
            </BesideField>} />;
}

/** When the chosen computer can do it, and the other kind of computer beside it. */
function WhenItCanStart({ cloud, machineName, machineWaits, phone }: RepeatResultViewProps & Readonly<{ phone: boolean }>) {
    if (!cloud?.chosen && !(machineName && machineWaits)) return null;
    return <View style={[styles.onlyWhile, cloud && !phone ? styles.beside : null]}>
        {cloud?.chosen ? <OutcomeRow testID="repeat-result.wakes" glyph="cloud" link={null} text={t('repeatResult.wakesItself')} />
            : <OutcomeRow testID="repeat-result.only-while" glyph="laptop" link={null} text={t('repeatResult.onlyWhile', { computer: machineName ?? '' })} />}
        {cloud ? <View style={phone ? styles.switchBelow : styles.switchBeside}><TextLinkButton testID="repeat-result.switch" presentation="inline" emphasis="semiBold" tone="strong" size="meta" onPress={cloud.onSwitch}
            label={cloud.chosen ? t('repeatResult.useComputer', { computer: cloud.other }) : t('repeatResult.useCloud', { price: cloud.price })} /></View> : null}
    </View>;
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
    beside: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', columnGap: theme.space.s12 },
    switchBeside: { marginLeft: 'auto' },
    // Under the words, not under their mark.
    switchBelow: { alignSelf: 'flex-start', marginLeft: 22, marginTop: theme.space.s8 },
    only: { flexDirection: 'row', alignItems: 'center', gap: 7 },
    line: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12, minHeight: 28, marginTop: theme.space.s16 },
    lineAction: { marginTop: -7, marginRight: -theme.space.s12 },
    lineActionText: { color: theme.colors.text.primary },
}));
