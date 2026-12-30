import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { SessionInitialTriggerV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { MenuRowValue } from '@/components/ui/lists/SelectableRow';
import { FloatingOverlay, type FloatingOverlayArrow } from '@/components/ui/overlays/FloatingOverlay';
import { Text } from '@/components/ui/text/Text';
import { WorkflowRunComputerLine } from '@/components/workflows/presentation/WorkflowRunComputerLine';
import { useScheduledPresetRule } from '@/components/settings/machines/managed/useScheduledPresetRule';
import { WorkflowSentenceChip, WorkflowSentenceUnit } from '@/components/workflows/sentence/WorkflowSentenceChip';
import { workflowSentenceStyles } from '@/components/workflows/sentence/workflowSentenceStyles';
import { formatCronSentence, formatTriggerSummary, monthlyDayId, monthlyDayOptions, weekdayName } from '@/components/workflows/triggers/formatTriggerSummary';
import { lowerTriggerSentenceStart } from '@/components/workflows/triggers/lowerTriggerSentenceStart';
import {
    buildTriggerDefinition,
    createDefaultWhen,
    readDeviceTimeZone,
    type SessionTriggerWhenKind,
    type TriggerWhenValue,
} from '@/components/workflows/triggers/sessionTriggerForm';
import { buildSimpleScheduleCron, formatClockTime, formatClockTimeInput, hasElapsedOnceSchedule,
    isOnceScheduleTimePast, parseScheduleTime, resolveOnceSchedule, SIMPLE_SCHEDULE_WEEKDAYS,
    type MonthlyOrdinal, type SimpleSchedule } from '@/components/workflows/triggers/triggerSchedule';
import { randomUUID } from '@/platform/randomUUID';
import type { NewSessionAutomationTriggerDraft } from '@/sync/domains/automations/automationDraft';
import { t } from '@/text';
import { TriggerRunsOnRow } from '@/components/workflows/triggers/TriggerRunsOnRow';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { NewSessionAutomationControls, NewSessionAutomationIncomplete } from '../hooks/screenModel/useNewSessionAutomationCreation';
import { buildNewSessionInitialAutomation, newSessionAutomationWhenKinds } from '../modules/newSessionAutomationWhen';

export type NewSessionAutomationTarget = 'newSession' | 'thisSession';
type NewSessionAutomationRepeat = 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'monthlyWeekday' | 'once';
type EventKind = Exclude<SessionTriggerWhenKind, 'schedule'>;
type TimeChoice = Readonly<{ kind: 'time'; repeat: 'once'; chosenAt: number }>
    | Readonly<{ kind: 'time'; repeat: Exclude<NewSessionAutomationRepeat, 'once'> }>;
type EventChoice = Readonly<{ kind: 'event'; event: EventKind }>;
type WhenChoice = TimeChoice | EventChoice;
type NewSessionAutomationWhen = (TimeChoice & Readonly<{ hour: number; minute: number; day: number; ordinal: MonthlyOrdinal }>) | EventChoice;

type SentenceWord = 'runThisPrompt' | 'followUp' | 'at' | 'in' | 'everyHour' | 'everyDay' | 'everyWeekday' | 'everyWeek' | 'everyMonth'
    | 'once' | 'onEvent' | 'newSession' | 'thisSession' | 'notForCloud' | 'thenSend' | 'thenSendPlaceholder'
    | 'writePromptFirst' | 'add' | 'addSchedule' | 'openEditor' | 'needsAgent' | 'needsMachine' | 'needsCloudRuns' | 'editorCannotOpen';
const word = (key: SentenceWord): string => t(`workflows.triggers.composerSentence.${key}`);

const REPEATS: readonly NewSessionAutomationRepeat[] = ['hourly', 'daily', 'weekdays', 'weekly', 'monthlyWeekday', 'once'];
const REPEAT_WORD = {
    hourly: 'everyHour', daily: 'everyDay', weekdays: 'everyWeekday', weekly: 'everyWeek', monthlyWeekday: 'everyMonth', once: 'once',
} as const satisfies Record<NewSessionAutomationRepeat, SentenceWord>;
/** This session's events are the lifecycle kinds its owner lets the composer author. */
const EVENT_KINDS = newSessionAutomationWhenKinds('thisSession').filter((kind): kind is EventKind => kind !== 'schedule');
const ON_EVENT_ID = 'on-event';
const DEFAULT_TIME = { hour: 9, minute: 0, day: 1 } as const;

function whenLabel(when: WhenChoice): string {
    return when.kind === 'event'
        ? lowerTriggerSentenceStart(t(`workflows.triggers.kind.${when.event}`))
        : word(REPEAT_WORD[when.repeat]);
}

/** "every weekday at 9:00", "when a turn ends": the sentence's When as the summary line says it. */
function describeNewSessionAutomationWhen(when: NewSessionAutomationWhen, triggerWhen: TriggerWhenValue): string {
    if (when.kind === 'event' || when.repeat === 'hourly') return whenLabel(when);
    if ((when.repeat === 'weekly' || when.repeat === 'monthlyWeekday') && triggerWhen.kind === 'schedule') {
        const sentence = formatCronSentence(triggerWhen.expression);
        return sentence === null ? whenLabel(when) : lowerTriggerSentenceStart(sentence);
    }
    return t('workflows.triggers.composerSentence.whenAt', { when: whenLabel(when), time: formatClockTime(when) });
}

function nextOccurrenceDate(hour: number, minute: number, nowMs: number): string {
    const now = new Date(nowMs);
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute);
    if (isOnceScheduleTimePast(at.getTime(), nowMs)) at.setDate(at.getDate() + 1);
    return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

/** The trigger form's own When, so both targets save through the trigger form's builders. */
function toNewSessionAutomationTriggerWhen(when: NewSessionAutomationWhen): TriggerWhenValue | null {
    if (when.kind === 'event') return createDefaultWhen(when.event);
    const timezone = readDeviceTimeZone();
    if (when.repeat === 'once') {
        const time = formatClockTimeInput(when);
        const once = { date: nextOccurrenceDate(when.hour, when.minute, when.chosenAt), time, relative: '' };
        const scheduledAt = resolveOnceSchedule(once, when.chosenAt);
        return scheduledAt === null ? null : { kind: 'schedule', schedule: null, expression: '', timezone,
            once: { ...once, scheduledAt } };
    }
    const { repeat, hour, minute, day, ordinal } = when;
    const schedule: SimpleSchedule = repeat === 'monthlyWeekday' ? { repeat, hour, minute, day, ordinal } : { repeat, hour, minute, day };
    return { kind: 'schedule', schedule, expression: buildSimpleScheduleCron(schedule), timezone };
}

function editorRefusal(result: NewSessionAutomationIncomplete): string {
    if (result.reason === 'organization_unavailable') return result.message;
    return result.reason === 'agent_required' ? word('needsAgent')
        : result.reason === 'placement_required' ? word('needsMachine')
            : result.reason === 'cloud_runs_required' ? word('needsCloudRuns') : word('editorCannotOpen');
}

/** The rule the scheduled computers follow: the preset's own, whatever this session was given. */
function ScheduledPresetRule(props: Readonly<{ testID: string; placement: NonNullable<NewSessionAutomationControls['presetPlacement']> }>) {
    const rule = useScheduledPresetRule(props.placement);
    return rule === null ? null : <Text testID={props.testID} variant="body" style={styles.summaryRule}>{rule}</Text>;
}

/** One choice of the sentence and the menu it opens: the shared sentence chip over the app's dropdown. */
function SentenceChoice(props: Readonly<{
    testID: string;
    title: string;
    label: string;
    items: readonly DropdownMenuItem[];
    selectedId: string;
    onSelect: (id: string) => void;
}>) {
    const [open, setOpen] = React.useState(false);
    const anchorRef = React.useRef<View>(null);
    return <DropdownMenu
        testID={`${props.testID}-menu`}
        open={open}
        onOpenChange={setOpen}
        items={props.items}
        selectedId={props.selectedId}
        matchTriggerWidth={false}
        popoverPhonePresentation="sheet"
        popoverAccessibilityLabel={props.title}
        onSelect={(id) => {
            setOpen(false);
            props.onSelect(id);
        }}
        trigger={({ toggle }) => <WorkflowSentenceChip anchorRef={anchorRef} testID={props.testID} kind="option" caret
            title={props.title} label={props.label} open={open} hasPopup="menu" onPress={toggle} />}
    />;
}

/**
 * Automations from the composer (PLAN §The composer, lab `fAuto`): one sentence, "Run this prompt [when] at [time] in
 * [a new session | this session]", a summary line saying what will happen, then the press that puts it in the draft. "This session" is a
 * session trigger created with the session (Then send); "a new session" is a row the composer's Create automation
 * makes on Send. An event When drops "at [time]".
 */
export function NewSessionAutomationSentence(props: Readonly<{
    testID?: string;
    maxHeight: number;
    arrow?: FloatingOverlayArrow;
    /** A phone sheet names the popover in its header, so the body drops its title. */
    titled: boolean;
    newSession?: NewSessionAutomationControls;
    /** The chosen computer refuses automations that come with the Session it starts. */
    thisSessionUnavailable?: boolean;
    initialTriggerRunsOn?: ServerAccountScopeLifetime | null;
    onAddThisSession: (entry: SessionInitialTriggerV1) => void | false | Promise<void | false>;
    onChooseWorkflow?: (when: TriggerWhenValue) => void;
    /** Added or handed to the editor: the popover's work is done. */
    onDone: () => void;
    onCancel: () => void;
}>) {
    const testID = props.testID ?? 'new-session-automation';
    const { theme } = useUnistyles();
    const controls = props.newSession;
    const newSessionListed = controls !== undefined && controls.availability !== 'feature_unavailable';
    const newSessionReason = controls?.availability === 'cloud_unavailable' ? word('notForCloud') : null;
    const newSessionOpen = newSessionListed && newSessionReason === null;
    const [target, setTarget] = React.useState<NewSessionAutomationTarget>(newSessionOpen ? 'newSession' : 'thisSession');
    const [when, setWhen] = React.useState<WhenChoice>(() => newSessionOpen
        ? { kind: 'time', repeat: 'weekdays' }
        : { kind: 'event', event: 'turnEnds' });
    const [day, setDay] = React.useState<number>(DEFAULT_TIME.day);
    const [ordinal, setOrdinal] = React.useState<MonthlyOrdinal>('first');
    const [clockTime, setClockTime] = React.useState(() => formatClockTimeInput(DEFAULT_TIME));
    const [thenSend, setThenSend] = React.useState('');
    const [project, setProject] = React.useState<WorkflowRunsOnTargetV1 | null>(null);
    const [refusal, setRefusal] = React.useState<string | null>(null);

    const here = target === 'thisSession';
    const whenItems = React.useMemo<DropdownMenuItem[]>(() => {
        const times: DropdownMenuItem[] = REPEATS.map((repeat) => ({ id: repeat, testID: `${testID}-when:${repeat}`,
            title: word(REPEAT_WORD[repeat]), checked: when.kind === 'time' && when.repeat === repeat }));
        if (!here) return [...times, { id: ON_EVENT_ID, testID: `${testID}-when:event`, title: word('onEvent'), category: 'event' }];
        const events: DropdownMenuItem[] = EVENT_KINDS.map((event) => ({ id: event, testID: `${testID}-when:${event}`,
            title: lowerTriggerSentenceStart(t(`workflows.triggers.kind.${event}`)), checked: when.kind === 'event' && when.event === event }));
        return [...events, ...times.map((item) => ({ ...item, category: 'time' }))];
    }, [here, testID, when]);
    const weekdays = React.useMemo<DropdownMenuItem[]>(() => SIMPLE_SCHEDULE_WEEKDAYS.map((value) => ({
        id: String(value), testID: `${testID}-weekday:${value}`, title: weekdayName(value), checked: value === day,
    })), [day, testID]);
    const monthDays = React.useMemo(() => monthlyDayOptions().map(({ id, title, day: value, ordinal: which }) => ({
        id, title, testID: `${testID}-month-day:${id}`, day: value, ordinal: which, checked: value === day && which === ordinal,
    })), [day, ordinal, testID]);
    const targetItems = React.useMemo<DropdownMenuItem[]>(() => [
        ...(!newSessionListed ? [] : [{ id: 'newSession', testID: `${testID}-in:new`, title: word('newSession'), checked: !here,
            disabled: newSessionReason !== null,
            ...(newSessionReason === null ? {} : {
                rightElement: <MenuRowValue value={newSessionReason} />,
                accessibilityLabel: `${word('newSession')}. ${newSessionReason}`,
            }) }]),
        ...(props.thisSessionUnavailable ? [] : [{ id: 'thisSession', testID: `${testID}-in:here`, title: word('thisSession'), checked: here }]),
    ], [here, newSessionListed, newSessionReason, props.thisSessionUnavailable, testID]);

    const hourly = when.kind === 'time' && when.repeat === 'hourly';
    const parsedTime = hourly ? { hour: DEFAULT_TIME.hour, minute: 0 } : when.kind === 'time'
        ? parseScheduleTime({ ...DEFAULT_TIME, day, repeat: 'daily' }, clockTime) : null;
    const resolved = when.kind === 'event' ? when : parsedTime === null ? null : { ...when, ...parsedTime, day, ordinal };
    const triggerWhen = resolved === null ? null : toNewSessionAutomationTriggerWhen(resolved);
    const definition = here || triggerWhen === null ? null : buildTriggerDefinition({ when: triggerWhen, enabled: true, sessionId: null });
    const openEditor = (rows: readonly NewSessionAutomationTriggerDraft[]) => {
        if (controls === undefined) return;
        const result = controls.openEditor(rows);
        if (result === false) return;
        if (result === null) props.onDone();
        else setRefusal(editorRefusal(result));
    };
    const selectWhen = (id: string) => {
        setRefusal(null);
        if (id === ON_EVENT_ID) {
            // A new session starting on an event is the editor's: it picks the event and its filter.
            openEditor(controls?.triggers ?? []);
            return;
        }
        if (id === 'once') {
            setWhen({ kind: 'time', repeat: id, chosenAt: Date.now() });
            return;
        }
        const repeat = REPEATS.find((candidate) => candidate !== 'once' && candidate === id);
        if (repeat !== undefined && repeat !== 'once') {
            setWhen({ kind: 'time', repeat });
            return;
        }
        setWhen({ kind: 'event', event: id as EventKind });
    };
    const selectTarget = (id: string) => {
        setRefusal(null);
        const next = id as NewSessionAutomationTarget;
        setTarget(next);
        // A new session starts on a time (the editor owns event starts); a follow-up in this session starts on its
        // usual event, when a turn ends (lab `fAuto` here).
        if (next === 'newSession' && when.kind === 'event') setWhen({ kind: 'time', repeat: 'weekdays' });
        if (next === 'thisSession' && when.kind === 'time') setWhen({ kind: 'event', event: 'turnEnds' });
    };

    const promptMissing = !here && controls !== undefined && controls.readPrompt().trim().length === 0;
    const thisSessionClosed = here && props.thisSessionUnavailable;
    const thisSessionEntry = here && !thisSessionClosed && triggerWhen !== null
        ? buildNewSessionInitialAutomation(triggerWhen, thenSend) : null;
    const missingPlacement = here && props.initialTriggerRunsOn !== undefined && project === null;
    const complete = here ? thisSessionEntry !== null && !missingPlacement : definition !== null && !promptMissing;
    const oncePreview = triggerWhen?.kind === 'schedule' && triggerWhen.once !== undefined
        ? thisSessionEntry?.trigger ?? definition ?? buildTriggerDefinition({ when: triggerWhen, enabled: true, sessionId: null })
        : null;
    const whenWords = oncePreview?.kind === 'schedule' && oncePreview.schedule.kind === 'once'
        ? lowerTriggerSentenceStart(formatTriggerSummary(oncePreview))
        : resolved === null || triggerWhen === null ? null : describeNewSessionAutomationWhen(resolved, triggerWhen);
    const summary = refusal ?? (missingPlacement ? t('pluginSurfaces.state.sourceRequired.title')
        : whenWords === null ? t('workflows.triggers.popover.invalidSchedule')
        : promptMissing ? word('writePromptFirst')
            : here ? t('workflows.triggers.composerSentence.summaryHere', { when: whenWords })
                : t('workflows.triggers.composerSentence.summaryNew', { when: whenWords }));
    const withDraft = (rows: readonly NewSessionAutomationTriggerDraft[]) => definition === null ? rows
        : [...rows, { clientId: randomUUID(), definition }];
    const confirmShownTime = () => {
        if (oncePreview === null || !hasElapsedOnceSchedule(oncePreview, Date.now())) return true;
        setRefusal(t('sessionsList.reminders.futureTimeRequired'));
        return false;
    };
    const add = async () => {
        if (!confirmShownTime()) return;
        if (here) {
            if (thisSessionEntry === null || missingPlacement) return;
            if (await props.onAddThisSession({ ...thisSessionEntry, ...(project ? { project } : {}) }) === false) return;
        } else {
            if (controls?.replaceTriggers === undefined || definition === null || promptMissing) return;
            if (controls.replaceTriggers(withDraft(controls.triggers)) === false) return;
        }
        props.onDone();
    };

    const atWord = word('at');
    // The quiet way out to a fuller editor: beside the actions, or under them on a phone's sheet.
    const elsewhere = here || controls === undefined ? null : <View><TextLinkButton testID={`${testID}-editor`} size="body"
        label={word('openEditor')} disabled={triggerWhen === null} onPress={() => {
            if (confirmShownTime()) openEditor(withDraft(controls.triggers));
        }} /></View>;
    return <FloatingOverlay maxHeight={props.maxHeight} scrollEnabled surfaceChrome="theme" arrow={props.arrow ?? false}
        footer={<RoundButtonSizeScope size="small" presentation="uniform"><View style={props.titled ? styles.foot : [styles.foot, styles.footSheet]}>
            {props.titled ? elsewhere : null}
            {here && !thisSessionClosed && props.onChooseWorkflow && triggerWhen !== null ? <TextLinkButton testID={`${testID}-workflow`}
                label={t('workflows.triggers.then.runWorkflow')}
                onPress={() => { if (confirmShownTime()) props.onChooseWorkflow?.(triggerWhen); }} /> : null}
            <View style={styles.footEnd}>
                <RoundButton size="small" display="inverted" testID={`${testID}-cancel`} title={t('common.cancel')} onPress={props.onCancel} />
                {here || controls?.replaceTriggers ? <RoundButton size="small" testID={`${testID}-add`}
                    title={word(here ? 'add' : 'addSchedule')} disabled={!complete} onPress={add} /> : null}
            </View>
            {props.titled ? null : elsewhere}
        </View></RoundButtonSizeScope>}>
        <View testID={testID} style={styles.body}>
            {props.titled ? <Text variant="label" emphasis="semiBold" accessibilityRole="header">
                {t('workflows.triggers.section.title')}</Text> : null}
            <View style={workflowSentenceStyles.line}>
                <WorkflowSentenceUnit word={word(here ? 'followUp' : 'runThisPrompt')}>
                    <SentenceChoice testID={`${testID}-when`} title={t('workflows.triggers.section.title')} label={whenLabel(when)}
                        items={whenItems} selectedId={when.kind === 'event' ? when.event : when.repeat} onSelect={selectWhen} />
                </WorkflowSentenceUnit>
                {when.kind === 'time' && when.repeat === 'weekly' ? <WorkflowSentenceUnit>
                    <SentenceChoice testID={`${testID}-weekday`} title={t('workflows.triggers.popover.day')} label={weekdayName(day)}
                        items={weekdays} selectedId={String(day)} onSelect={(id) => {
                            const selectedDay = SIMPLE_SCHEDULE_WEEKDAYS.find(value => String(value) === id);
                            if (selectedDay !== undefined) setDay(selectedDay);
                        }} />
                </WorkflowSentenceUnit> : null}
                {when.kind === 'time' && when.repeat === 'monthlyWeekday' ? <WorkflowSentenceUnit>
                    <SentenceChoice testID={`${testID}-month-day`} title={t('workflows.triggers.popover.day')}
                        label={lowerTriggerSentenceStart(monthDays.find(item => item.id === monthlyDayId({ day, ordinal }))?.title ?? '')}
                        items={monthDays} selectedId={monthlyDayId({ day, ordinal })} onSelect={(id) => {
                            const chosen = monthDays.find(item => item.id === id);
                            if (chosen === undefined) return;
                            setDay(chosen.day);
                            setOrdinal(chosen.ordinal);
                        }} />
                </WorkflowSentenceUnit> : null}
                {when.kind === 'time' && !hourly ? <WorkflowSentenceUnit {...(atWord ? { word: atWord } : {})}>
                    <FieldTextInput testID={`${testID}-time`} value={clockTime} invalid={parsedTime === null}
                        accessibilityLabel={t('workflows.triggers.popover.at')} autoCapitalize="none" selectTextOnFocus
                        placeholder="HH:MM" presentation="inline" style={workflowSentenceStyles.timeField} textAlign="center" onChangeText={(text) => {
                            setRefusal(null);
                            setClockTime(text);
                            if (when.repeat === 'once') setWhen({ ...when, chosenAt: Date.now() });
                        }} />
                </WorkflowSentenceUnit> : null}
                <WorkflowSentenceUnit word={word('in')}>
                    <SentenceChoice testID={`${testID}-in`} title={word('in')} label={word(here ? 'thisSession' : 'newSession')}
                        items={targetItems} selectedId={target} onSelect={selectTarget} />
                </WorkflowSentenceUnit>
            </View>
            {here ? <View style={styles.field}>
                <Text variant="label" emphasis="semiBold">{word('thenSend')}</Text>
                <FieldTextInput testID={`${testID}-then`} value={thenSend} multiline placeholder={word('thenSendPlaceholder')}
                    accessibilityLabel={word('thenSend')} onChangeText={setThenSend} />
            </View> : null}
            {here && props.initialTriggerRunsOn !== undefined ? <TriggerRunsOnRow testID={`${testID}-runs-on`}
                target={project} onChange={setProject} accountLifetime={props.initialTriggerRunsOn}
                description={t('workflows.triggers.editor.runsOnAccountDescription')} /> : null}
            <View style={styles.summary}>
                <Icon name="lightning" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                <View style={styles.summaryText}>
                    <Text testID={`${testID}-summary`} variant="body" style={styles.summaryRule}
                        accessibilityLiveRegion="polite">{summary}</Text>
                    {!here && refusal === null && complete && controls?.presetPlacement
                        ? <><ScheduledPresetRule testID={`${testID}-scheduled-rule`} placement={controls.presetPlacement} />
                            <WorkflowRunComputerLine testID={`${testID}-computer-cost`} placement={controls.presetPlacement}
                                scheduled={when.kind !== 'event'} /></> : null}
                </View>
            </View>
        </View>
    </FloatingOverlay>;
}

const styles = StyleSheet.create((theme) => ({
    body: {
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s16,
        gap: theme.space.s16,
    },
    field: {
        gap: theme.space.s6,
    },
    summary: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s12,
        paddingVertical: theme.space.s10,
        borderRadius: theme.borderRadius.md,
        backgroundColor: theme.colors.surface.selected,
    },
    summaryText: {
        flex: 1,
        gap: theme.space.s4,
    },
    summaryRule: {
        color: theme.colors.text.secondary,
    },
    foot: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: theme.space.s8,
        padding: theme.space.s16,
    },
    footSheet: {
        flexDirection: 'column',
        flexWrap: 'nowrap',
        gap: theme.space.s16,
    },
    footEnd: {
        marginLeft: 'auto',
        flexDirection: 'row',
        gap: theme.space.s8,
    },
}));
