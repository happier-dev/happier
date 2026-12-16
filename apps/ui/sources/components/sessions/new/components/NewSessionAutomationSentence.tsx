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
import { WorkflowSentenceChip, WorkflowSentenceUnit } from '@/components/workflows/sentence/WorkflowSentenceChip';
import { workflowSentenceStyles } from '@/components/workflows/sentence/workflowSentenceStyles';
import { lowerTriggerSentenceStart } from '@/components/workflows/triggers/formatTriggerSummary';
import {
    buildTriggerDefinition,
    readDeviceTimeZone,
    type SessionTriggerWhenKind,
    type TriggerWhenValue,
} from '@/components/workflows/triggers/sessionTriggerForm';
import { buildSimpleScheduleCron, formatClockTime } from '@/components/workflows/triggers/triggerSchedule';
import { randomUUID } from '@/platform/randomUUID';
import type { NewSessionAutomationTriggerDraft } from '@/sync/domains/automations/automationDraft';
import { t } from '@/text';

import type { NewSessionAutomationControls, NewSessionAutomationIncomplete } from '../hooks/screenModel/useNewSessionAutomationCreation';
import { buildNewSessionInitialAutomation, newSessionAutomationWhenKinds } from '../modules/newSessionAutomationWhen';

export type NewSessionAutomationTarget = 'newSession' | 'thisSession';
/** A repeating time or once; `hourly` runs on the hour, so it has no time to choose. */
export type NewSessionAutomationRepeat = 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'once';
type EventKind = Exclude<SessionTriggerWhenKind, 'schedule'>;
export type NewSessionAutomationWhen =
    | Readonly<{ kind: 'time'; repeat: NewSessionAutomationRepeat; hour: number; minute: number }>
    | Readonly<{ kind: 'event'; event: EventKind }>;

type SentenceWord = 'runThisPrompt' | 'followUp' | 'at' | 'in' | 'everyHour' | 'everyDay' | 'everyWeekday' | 'everyWeek'
    | 'once' | 'onEvent' | 'newSession' | 'thisSession' | 'notForCloud' | 'thenSend' | 'thenSendPlaceholder'
    | 'writePromptFirst' | 'add' | 'openEditor' | 'needsAgent' | 'needsMachine' | 'editorCannotOpen';
const word = (key: SentenceWord): string => t(`workflows.triggers.composerSentence.${key}`);

const REPEATS: readonly NewSessionAutomationRepeat[] = ['hourly', 'daily', 'weekdays', 'weekly', 'once'];
const REPEAT_WORD = {
    hourly: 'everyHour', daily: 'everyDay', weekdays: 'everyWeekday', weekly: 'everyWeek', once: 'once',
} as const satisfies Record<NewSessionAutomationRepeat, SentenceWord>;
/** This session's events are the lifecycle kinds its owner lets the composer author. */
const EVENT_KINDS = newSessionAutomationWhenKinds('thisSession').filter((kind): kind is EventKind => kind !== 'schedule');
const ON_EVENT_ID = 'on-event';
/** Half-hour steps: the sentence picks a time of day; the editor keeps any other minute. */
const TIMES = Array.from({ length: 48 }, (_, index) => ({ hour: Math.floor(index / 2), minute: (index % 2) * 30 }));
const DEFAULT_TIME = { hour: 9, minute: 0 } as const;

function whenLabel(when: NewSessionAutomationWhen): string {
    return when.kind === 'event'
        ? lowerTriggerSentenceStart(t(`workflows.triggers.kind.${when.event}`))
        : word(REPEAT_WORD[when.repeat]);
}

/** "every weekday at 9:00", "when a turn ends": the sentence's When as the summary line says it. */
export function describeNewSessionAutomationWhen(when: NewSessionAutomationWhen): string {
    if (when.kind === 'event' || when.repeat === 'hourly') return whenLabel(when);
    return t('workflows.triggers.composerSentence.whenAt', { when: whenLabel(when), time: formatClockTime(when) });
}

function nextOccurrenceDate(hour: number, minute: number, nowMs: number): string {
    const now = new Date(nowMs);
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute);
    if (at.getTime() <= nowMs) at.setDate(at.getDate() + 1);
    return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

/** The trigger form's own When, so both targets save through the trigger form's builders. */
export function toNewSessionAutomationTriggerWhen(when: NewSessionAutomationWhen, nowMs: number): TriggerWhenValue {
    if (when.kind === 'event') return { kind: when.event };
    const timezone = readDeviceTimeZone();
    if (when.repeat === 'once') {
        const time = `${String(when.hour).padStart(2, '0')}:${String(when.minute).padStart(2, '0')}`;
        return { kind: 'schedule', schedule: null, expression: '', timezone,
            once: { date: nextOccurrenceDate(when.hour, when.minute, nowMs), time, relative: '' } };
    }
    const schedule = { repeat: when.repeat, hour: when.hour, minute: when.repeat === 'hourly' ? 0 : when.minute, day: 1 };
    return { kind: 'schedule', schedule, expression: buildSimpleScheduleCron(schedule), timezone };
}

function editorRefusal(result: NewSessionAutomationIncomplete): string {
    return result.reason === 'agent_required' ? word('needsAgent')
        : result.reason === 'placement_required' ? word('needsMachine') : word('editorCannotOpen');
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
 * [a new session | this session]", a summary line saying what will happen, then Add automation. "This session" is a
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
    onAddThisSession: (entry: SessionInitialTriggerV1) => void;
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
    const [when, setWhen] = React.useState<NewSessionAutomationWhen>(() => newSessionOpen
        ? { kind: 'time', repeat: 'weekdays', ...DEFAULT_TIME }
        : { kind: 'event', event: 'turnEnds' });
    const [thenSend, setThenSend] = React.useState('');
    const [refusal, setRefusal] = React.useState<string | null>(null);
    const lastTime = React.useRef<{ hour: number; minute: number }>(DEFAULT_TIME);
    if (when.kind === 'time') lastTime.current = { hour: when.hour, minute: when.minute };

    const here = target === 'thisSession';
    const whenItems = React.useMemo<DropdownMenuItem[]>(() => {
        const times: DropdownMenuItem[] = REPEATS.map((repeat) => ({ id: repeat, testID: `${testID}-when:${repeat}`,
            title: word(REPEAT_WORD[repeat]), checked: when.kind === 'time' && when.repeat === repeat }));
        if (!here) return [...times, { id: ON_EVENT_ID, testID: `${testID}-when:event`, title: word('onEvent'), category: 'event' }];
        const events: DropdownMenuItem[] = EVENT_KINDS.map((event) => ({ id: event, testID: `${testID}-when:${event}`,
            title: lowerTriggerSentenceStart(t(`workflows.triggers.kind.${event}`)), checked: when.kind === 'event' && when.event === event }));
        return [...events, ...times.map((item) => ({ ...item, category: 'time' }))];
    }, [here, testID, when]);
    const timeItems = React.useMemo<DropdownMenuItem[]>(() => TIMES.map((time) => (
        { id: `${time.hour}:${time.minute}`, title: formatClockTime(time),
            checked: when.kind === 'time' && when.hour === time.hour && when.minute === time.minute })), [when]);
    const targetItems = React.useMemo<DropdownMenuItem[]>(() => [
        ...(!newSessionListed ? [] : [{ id: 'newSession', testID: `${testID}-in:new`, title: word('newSession'), checked: !here,
            disabled: newSessionReason !== null,
            ...(newSessionReason === null ? {} : {
                rightElement: <MenuRowValue value={newSessionReason} />,
                accessibilityLabel: `${word('newSession')}. ${newSessionReason}`,
            }) }]),
        { id: 'thisSession', testID: `${testID}-in:here`, title: word('thisSession'), checked: here },
    ], [here, newSessionListed, newSessionReason, testID]);

    const nowMs = Date.now();
    const triggerWhen = toNewSessionAutomationTriggerWhen(when, nowMs);
    const definition = here ? null : buildTriggerDefinition({ when: triggerWhen, enabled: true, sessionId: null });
    const openEditor = (rows: readonly NewSessionAutomationTriggerDraft[]) => {
        if (controls === undefined) return;
        const result = controls.openEditor(rows);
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
        if ((REPEATS as readonly string[]).includes(id)) {
            setWhen({ kind: 'time', repeat: id as NewSessionAutomationRepeat, ...lastTime.current });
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
        if (next === 'newSession' && when.kind === 'event') setWhen({ kind: 'time', repeat: 'weekdays', ...lastTime.current });
        if (next === 'thisSession' && when.kind === 'time') setWhen({ kind: 'event', event: 'turnEnds' });
    };

    const whenWords = describeNewSessionAutomationWhen(when);
    const promptMissing = !here && controls !== undefined && controls.readPrompt().trim().length === 0;
    const thisSessionEntry = here ? buildNewSessionInitialAutomation(triggerWhen, thenSend) : null;
    const complete = here ? thisSessionEntry !== null : definition !== null && !promptMissing;
    const summary = refusal ?? (promptMissing ? word('writePromptFirst')
        : here ? t('workflows.triggers.composerSentence.summaryHere', { when: whenWords })
            : t('workflows.triggers.composerSentence.summaryNew', { when: whenWords }));
    const withDraft = (rows: readonly NewSessionAutomationTriggerDraft[]) => definition === null ? rows
        : [...rows, { clientId: randomUUID(), definition }];
    const add = () => {
        if (here) {
            if (thisSessionEntry === null) return;
            props.onAddThisSession(thisSessionEntry);
        } else {
            if (controls?.replaceTriggers === undefined || definition === null || promptMissing) return;
            controls.replaceTriggers(withDraft(controls.triggers));
        }
        props.onDone();
    };

    const atWord = word('at');
    return <FloatingOverlay maxHeight={props.maxHeight} scrollEnabled surfaceChrome="theme" arrow={props.arrow ?? false}
        footer={<RoundButtonSizeScope size="small" presentation="uniform"><View style={styles.foot}>
            {here || controls === undefined ? null : <TextLinkButton testID={`${testID}-editor`} label={word('openEditor')}
                onPress={() => openEditor(withDraft(controls.triggers))} />}
            <View style={styles.footEnd}>
                <RoundButton size="small" display="inverted" testID={`${testID}-cancel`} title={t('common.cancel')} onPress={props.onCancel} />
                {here || controls?.replaceTriggers ? <RoundButton size="small" testID={`${testID}-add`}
                    title={word('add')} disabled={!complete} onPress={add} /> : null}
            </View>
        </View></RoundButtonSizeScope>}>
        <View testID={testID} style={styles.body}>
            {props.titled ? <Text variant="label" emphasis="semiBold" accessibilityRole="header">
                {t('workflows.triggers.section.title')}</Text> : null}
            <View style={workflowSentenceStyles.line}>
                <WorkflowSentenceUnit word={word(here ? 'followUp' : 'runThisPrompt')}>
                    <SentenceChoice testID={`${testID}-when`} title={t('workflows.triggers.section.title')} label={whenLabel(when)}
                        items={whenItems} selectedId={when.kind === 'event' ? when.event : when.repeat} onSelect={selectWhen} />
                </WorkflowSentenceUnit>
                {/* An event or an hourly When has no time of day: "at [time]" drops out. */}
                {when.kind === 'time' && when.repeat !== 'hourly' ? <WorkflowSentenceUnit {...(atWord ? { word: atWord } : {})}>
                    <SentenceChoice testID={`${testID}-time`} title={formatClockTime(when)} label={formatClockTime(when)}
                        items={timeItems} selectedId={`${when.hour}:${when.minute}`}
                        onSelect={(id) => {
                            const [hour = DEFAULT_TIME.hour, minute = DEFAULT_TIME.minute] = id.split(':').map(Number);
                            setWhen({ ...when, hour, minute });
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
            <View style={styles.summary}>
                <Icon name="lightning" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                <Text testID={`${testID}-summary`} variant="body" style={styles.summaryText}
                    accessibilityLiveRegion="polite">{summary}</Text>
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
        color: theme.colors.text.secondary,
    },
    foot: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: theme.space.s8,
        padding: theme.space.s16,
    },
    footEnd: {
        marginLeft: 'auto',
        flexDirection: 'row',
        gap: theme.space.s8,
    },
}));
