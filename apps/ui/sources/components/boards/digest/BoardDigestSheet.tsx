import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { deriveAutomationDefinitionDisplayV1 } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import { NotificationDestinationSelectionV1Schema } from '@happier-dev/channels-protocol/v1';
import { readAccountAttentionDeliveryPolicy } from '@happier-dev/protocol/account/settings/accountSettings';
import { readAccountNotificationPreference } from '@happier-dev/protocol/actions/settings/notificationPreferenceMutations';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1, boardDigestDefaultMessageV1, ReportsBoardDigestResultV1Schema } from '@happier-dev/protocol/reports/reportDigestActionV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { FieldCardRowsContext, ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { Text } from '@/components/ui/text/Text';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { createDefaultWhen, type NotificationSendTo } from '@/components/workflows/triggers/sessionTriggerForm';
import { ScheduleRows, SendToSelect } from '@/components/workflows/triggers/TriggerPopover';
import { estimateScheduledBoardDigest, ScheduledQueryEstimateRow } from '@/components/workflows/triggers/ScheduledQueryEstimateRows';
import { TriggerRunsOnRow } from '@/components/workflows/triggers/TriggerRunsOnRow';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { formatNotificationSendTo } from '@/components/workflows/triggers/useNotificationSendToChoice';
import { useNotifyMeChannelOptions } from '@/components/workflows/triggers/useTriggerThenOptions';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { describeNotificationAttachmentRefusal, isNotificationDeliveryUnknown, readNotificationDelivery, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { useSettingsSelector } from '@/sync/domains/state/storage';
import { addWorkflowTrigger, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { describeAccountWorkflowLibraryRecord } from '@/components/workflows/library/workflowLibraryCollection';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import {
    buildBoardDigestTestInput,
    buildBoardDigestWrite,
    readBoardDigests,
    type BoardDigestMissing,
    type BoardDigestRecord,
    type BoardDigestValue,
    type BoardDigestWidget,
} from './boardDigestRecord';

type BoardDigestSheetProps = Readonly<{
    boardId: string;
    boardName: string;
    /** The Board's widgets as the sheet opened, each with what a digest would send from it. */
    widgets: readonly BoardDigestWidget[];
}>;

const MISSING_REASON = {
    widgets: 'boards.digest.needsWidgets',
    machine: 'boards.digest.needsMachine',
    schedule: 'boards.digest.needsSchedule',
    disclosure: 'boards.digest.needsDisclosure',
} as const satisfies Record<BoardDigestMissing, string>;

const ACCOUNT_INLINE = { scope: 'account_inline' } as const;

type FooterStatus = Readonly<{ text: string; tone?: 'danger' }>;

/**
 * What became of a test: the outcome, then who got it, who didn't and why, and who may have it although the answer was
 * lost. "Couldn't send" is only said when nobody can have it. The danger tone gives these lines a row of their own.
 */
function describeTestDelivery(outcome: string, reachedNobody: boolean, result: unknown, chosen: readonly NotificationSendTo[],
    channelLabel: (channelId: string) => string): FooterStatus {
    const { reached = [], notReached = [] } = readNotificationDelivery(result);
    if (notReached.length === 0) return { text: outcome };
    const describe = (entry: NotificationSendTo) => formatNotificationSendTo(channelLabel(entry.channelId), entry.destination);
    const reachedPlaces = [...new Set(reached.map(entry => {
        const sendTo = NotificationDestinationSelectionV1Schema.safeParse(entry);
        return describe(sendTo.success ? sendTo.data : { channelId: entry.channelId });
    }))];
    const missed = [...new Set(notReached.map(entry => entry.channelId))].flatMap(channelId => {
        const reasons = [...new Set(notReached.filter(entry => entry.channelId === channelId).map(entry => entry.reason))];
        // A reason names its channel, not its recipient, so a recipient is named only when it is the one left.
        const left = chosen.filter(entry => entry.channelId === channelId).map(describe).filter(place => !reachedPlaces.includes(place));
        const place = left.length === 1 ? left[0]! : channelLabel(channelId);
        return reasons.map(reason => ({ place, unknown: isNotificationDeliveryUnknown(reason),
            why: describeNotificationAttachmentRefusal(reason) }));
    });
    const placesOf = (entries: typeof missed) => [...new Set(entries.map(entry => entry.place))].join(', ');
    const unknown = missed.filter(entry => entry.unknown);
    const refused = missed.filter(entry => !entry.unknown);
    const lines = [
        reachedNobody && unknown.length > 0 ? null : outcome,
        reachedPlaces.length > 0 ? joinHappierFacts(t('boards.digest.testReached'), reachedPlaces.join(', ')) : null,
        ...[...new Set(refused.map(entry => entry.why))].map(why => joinHappierFacts(t('workflows.run.notReached'),
            placesOf(refused.filter(entry => entry.why === why)), why)),
        unknown.length > 0 ? joinHappierFacts(placesOf(unknown), t('boards.digest.deliveryUnknown')) : null,
    ];
    return { text: lines.filter(Boolean).join('\n'), tone: 'danger' };
}

/** The Account turned "Show message content" off, so a digest arrives without its words. */
function hidesDigestContent(settings: unknown): boolean {
    return readAccountNotificationPreference(readAccountAttentionDeliveryPolicy(settings), 'messageContent') === false;
}

/** Board ⋯ → Send a digest (data-views v8): one small sheet over the Board's one digest Workflow. */
export function showBoardDigestSheet(props: BoardDigestSheetProps): void {
    Modal.show({
        component: BoardDigestSheet,
        webPlacement: 'top',
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md' }, testID: 'board-digest-sheet' },
        props,
    });
}

function BoardDigestSheet(props: BoardDigestSheetProps & CustomModalInjectedProps) {
    const read = useWorkflowTriggerSets(ACCOUNT_INLINE);
    const records = React.useMemo(() => readBoardDigests(read.sets, props.boardId), [read.sets, props.boardId]);
    // null: not chosen yet; 'new': a new digest; otherwise the chosen set.
    const [chosen, choose] = React.useState<string | null>(null);
    const record = chosen === null ? (records.length === 1 ? records[0]! : null)
        : chosen === 'new' ? null : records.find(entry => entry.set.automationId === chosen) ?? null;
    const picking = chosen === null && records.length > 1;
    const { setChrome, onClose } = props;
    const title = t('boards.digest.title', { board: props.boardName });

    if (read.status !== 'ready' || picking) {
        return <BoardDigestPicker {...props} title={title} status={read.status} retry={read.retry}
            records={picking ? records : []} onChoose={choose} />;
    }
    if (record?.kind === 'edited') return <BoardDigestEdited {...props} title={title} record={record} />;
    return <BoardDigestForm key={record?.set.automationId ?? 'new'} {...props} title={title} record={record}
        setChrome={setChrome} onClose={onClose} />;
}

function describeSchedule(record: BoardDigestRecord): string {
    if (record.kind === 'edited') return t('boards.digest.editedTitle');
    return formatTriggerSummary(record.set.triggers[0]!);
}

function BoardDigestPicker(props: BoardDigestSheetProps & CustomModalInjectedProps & Readonly<{
    title: string;
    status: 'loading' | 'ready' | 'failed';
    retry: () => void;
    records: readonly BoardDigestRecord[];
    onChoose: (automationId: string) => void;
}>) {
    const { setChrome, onClose, status, retry } = props;
    const gutter = useFlowSheetGutterPx();
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'pick', title: props.title,
            subtitle: status === 'ready' ? t('boards.digest.pickSubtitle', { count: props.records.length }) : t('boards.digest.subtitle'),
            footer: <ModalCardFooterActions cancel={{ onPress: onClose }} note={null}>
                {status === 'failed' ? <RoundButton testID="board-digest.retry" display="secondary" title={t('common.retry')} onPress={retry} /> : null}
            </ModalCardFooterActions> });
    }, [setChrome, onClose, status, retry, props.title, props.records.length]);
    if (status !== 'ready') {
        return <Text variant="meta" style={{ paddingHorizontal: gutter }} testID="board-digest.loading">{status === 'failed' ? t('boards.digest.loadFailed') : t('common.loading')}</Text>;
    }
    const widgetTitles = new Map(props.widgets.map(widget => [widget.id, widget.title]));
    return <ItemGroup surface="none">
        {props.records.map(record => {
            const automationId = record.set.automationId;
            const { name } = describeAccountWorkflowLibraryRecord(record.set);
            const selected = record.kind === 'sheet' ? record.value.widgets : record.widgets;
            const subtitle = joinHappierFacts(...selected.map(id => widgetTitles.get(id)), describeSchedule(record));
            return <Item key={automationId} testID={`board-digest.pick.${automationId}`} title={name} subtitle={subtitle}
                accessibilityLabel={joinHappierFacts(name, subtitle)} onPress={() => props.onChoose(automationId)} />;
        })}
        <Item testID="board-digest.pick.new" title={t('boards.digest.newDigest')} onPress={() => props.onChoose('new')} />
    </ItemGroup>;
}

function BoardDigestEdited(props: BoardDigestSheetProps & CustomModalInjectedProps & Readonly<{
    title: string;
    record: Extract<BoardDigestRecord, { kind: 'edited' }>;
}>) {
    const router = useRouter();
    const gutter = useFlowSheetGutterPx();
    const { setChrome, onClose, record } = props;
    React.useEffect(() => {
        const open = () => {
            onClose();
            router.push({ pathname: '/workflows', params: { trigger: record.set.automationId,
                ...(record.triggerId === null ? {} : { triggerId: record.triggerId }) } } as never);
        };
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'edited', title: props.title, subtitle: t('boards.digest.editedSubtitle'),
            footer: <ModalCardFooterActions cancel={{ onPress: onClose }} note={null}>
                <RoundButton testID="board-digest.open-workflow" title={t('boards.digest.openWorkflow')} onPress={open} />
            </ModalCardFooterActions> });
    }, [setChrome, onClose, router, record, props.title]);
    return <Text variant="meta" style={{ paddingHorizontal: gutter }} testID="board-digest.edited">{t('boards.digest.editedBody')}</Text>;
}

function initialValue(record: Extract<BoardDigestRecord, { kind: 'sheet' }> | null, widgets: readonly BoardDigestWidget[]): BoardDigestValue {
    if (record) return record.value;
    const when = createDefaultWhen('schedule');
    return {
        when: when.kind === 'schedule' ? when : { kind: 'schedule', schedule: null, expression: '', timezone: null },
        channels: [],
        message: '',
        project: null,
        // A new digest starts with what it can send without names; the person adds the rest.
        widgets: widgets.filter(widget => widget.reach === 'sends').map(widget => widget.id),
        attachPdf: false,
        discloseToHome: false,
    };
}

function BoardDigestForm(props: BoardDigestSheetProps & CustomModalInjectedProps & Readonly<{
    title: string;
    record: Extract<BoardDigestRecord, { kind: 'sheet' }> | null;
}>) {
    const { record, setChrome, onClose, boardId, boardName } = props;
    const gutter = useFlowSheetGutterPx();
    const [value, setValue] = React.useState(() => initialValue(record, props.widgets));
    const [status, setStatus] = React.useState<FooterStatus | null>(null);
    const [pending, setPending] = React.useState<'save' | 'test' | null>(null);
    const mode = useAccountEncryptionMode();
    const channels = useNotifyMeChannelOptions(true);
    const contentHidden = useSettingsSelector(hidesDigestContent, ['attentionDeliveryPolicyV1']);
    const present = React.useMemo(() => new Set(props.widgets.map(widget => widget.id)), [props.widgets]);
    // Saved widgets no longer on the Board: shown, and left out when the person saves.
    const removed = value.widgets.filter(id => !present.has(id));
    // Only widgets a digest can send are saved. An agent may have listed one it can't; its row shows unchecked.
    const chosen = React.useMemo(() => {
        const sendable = new Set(props.widgets.filter(widget => widget.reach !== 'unsendable').map(widget => widget.id));
        return { ...value, widgets: value.widgets.filter(id => sendable.has(id)) };
    }, [value, props.widgets]);
    const machineId = chosen.project?.machineId;
    const showEstimate = props.widgets.some(widget => widget.canEstimate && chosen.widgets.includes(widget.id));
    const accountLifetime = useActiveServerAccountScopeLifetime(showEstimate);
    const built = React.useMemo(() => buildBoardDigestWrite(boardId, chosen, mode), [boardId, chosen, mode]);
    const write = built.ready ? built.write : null;
    const blockedReason = built.ready ? undefined : t(MISSING_REASON[built.missing]);
    // The footer's own line says what is missing, above the buttons it holds back; nothing floats over them.
    const footerStatus = status?.text ?? blockedReason ?? null;
    const footerTone = status?.tone;
    const testInput = React.useMemo(() => buildBoardDigestTestInput(boardId, chosen), [boardId, chosen]);
    const change = React.useCallback((next: Partial<BoardDigestValue>) => {
        setStatus(null);
        setValue(current => ({ ...current, ...next }));
    }, []);
    const toggle = (id: string) => change({ widgets: value.widgets.includes(id)
        ? value.widgets.filter(entry => entry !== id) : [...value.widgets, id] });

    const submit = React.useCallback(async () => {
        if (!write) return;
        setPending('save');
        try {
            if (record) {
                const { enabled: _enabled, ...trigger } = write.trigger;
                await updateWorkflowTrigger({ automationId: record.set.automationId, triggerId: record.triggerId,
                    expectedRevision: record.set.revision,
                    patch: { target: write.target, project: write.project, trigger, enabled: true,
                        executionTarget: write.executionTarget, inputs: write.inputs, actionApproval: write.actionApproval } });
            } else {
                await addWorkflowTrigger({ ...write, display: deriveAutomationDefinitionDisplayV1({ title: boardName }) });
            }
            fireAndForget(sync.refreshAutomations());
            onClose();
        } catch (error) {
            // The owner's typed refusal is the message the person reads.
            setStatus({ text: error instanceof Error ? error.message : t('boards.digest.saveFailed') });
        } finally {
            setPending(null);
        }
    }, [write, record, onClose, boardName]);

    const sendTest = React.useCallback(async () => {
        if (!testInput) return;
        const options = channels.result?.kind === 'ready' ? channels.result.options : [];
        const show = (message: string, reachedNobody: boolean, delivery: unknown) => setStatus(describeTestDelivery(message, reachedNobody, delivery, chosen.channels,
            channelId => options.find(option => option.value === channelId)?.label ?? channelId));
        setPending('test');
        try {
            const result = await callWorkflowAction({ actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1, input: testInput,
                parseResult: value => ReportsBoardDigestResultV1Schema.parse(value) });
            show(t(result.deliveredChannels === 0 ? 'boards.digest.testFailed'
                : result.unavailableWidgets ? 'boards.digest.testSentIncomplete' : 'boards.digest.testSent'), result.deliveredChannels === 0, result);
        } catch (error) {
            // A test that reached nobody is refused with the same delivery facts a partly delivered one returns.
            const failure = error instanceof WorkflowActionError ? error : null;
            const message = failure?.rawCode === 'notification_delivery_unavailable' || !(error instanceof Error)
                ? t('boards.digest.testFailed')
                : error.message;
            const recovery = failure && failure.rawCode !== 'notification_delivery_unavailable'
                ? resolveActionExecutionFailureMessage(failure.actionFailure, message, { boardDigestTest: true })
                : null;
            show(recovery ?? message, failure?.rawCode === 'notification_delivery_unavailable', failure?.rawDetails);
        } finally {
            setPending(null);
        }
    }, [testInput, channels.result, chosen.channels]);

    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'form', title: props.title, subtitle: t('boards.digest.subtitle'),
            footer: <ModalCardFooterActions
                lead={footerStatus ? undefined : <Text variant="meta" style={styles.footerNote}>
                    {contentHidden ? t('boards.digest.contentHidden') : t('boards.digest.note')}
                </Text>} status={footerStatus} statusTestID="board-digest.status" statusTone={footerTone}>
                <RoundButton testID="board-digest.test" display="secondary" title={t('boards.digest.sendTest')}
                    disabled={!write || !testInput || pending !== null}
                    accessibilityHint={blockedReason} loading={pending === 'test'} onPress={sendTest} />
                <RoundButton testID="board-digest.submit" title={t(record ? 'common.save' : 'boards.digest.start')}
                    disabled={!write || pending !== null} accessibilityHint={blockedReason}
                    loading={pending === 'save'} onPress={submit} />
            </ModalCardFooterActions> });
    }, [setChrome, props.title, footerStatus, footerTone, testInput, pending, sendTest, submit, write, record, blockedReason, contentHidden]);

    return <ListPresentationProvider value="page" pageInsets="contained" sectionRhythm="column">
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            <FieldCardRowsContext.Provider value>
                <ScheduleRows testID="board-digest.when" when={value.when} onChange={next => {
                    if (next.kind === 'schedule') change({ when: next });
                }} pairedField={<SendToSelect testID="board-digest.to" stackField selected={value.channels}
                    machineId={value.project?.machineId ?? null}
                    onChange={next => change({ channels: next })}
                    options={channels.result?.kind === 'ready' ? channels.result.options : []}
                    failure={channels.result?.kind === 'failed'
                        ? { message: resolveWorkflowProblemPresentation(channels.result.error).message, retry: channels.retry } : null} />} />
                {/* The placeholder is the line the Action sends when this stays empty. */}
                <FieldValueItem testID="board-digest.message" fieldTestID="board-digest.message.field"
                    title={t('workflows.triggers.then.message')} accessoryLayout="stacked"
                    value={value.message} committedValue={record?.value.message ?? ''} allowEmpty
                    placeholder={boardDigestDefaultMessageV1(props.boardName)}
                    onDraftChange={message => change({ message })} onCommit={message => change({ message })} />
                <Item testID="board-digest.attach-pdf" title={t('boards.digest.attachPdf')}
                    leftElement={<SelectionCheckGlyph state={value.attachPdf ? 'checked' : 'unchecked'} />}
                    accessibilityRole="checkbox" accessibilityChecked={value.attachPdf} showChevron={false}
                    onPress={() => change({ attachPdf: !value.attachPdf })} />
                <TriggerRunsOnRow testID="board-digest.runs-on" target={value.project} onChange={next => change({ project: next })}
                    copyOnceScheduleWarning={value.when.kind === 'schedule'}
                    description={t('boards.digest.runsOnDescription')} />
                {showEstimate ? <ScheduledQueryEstimateRow key={JSON.stringify([machineId, chosen.widgets])}
                    testID="board-digest.query-estimate" accountLifetime={accountLifetime}
                    estimate={machineId ? (accountLifetime, signal) => estimateScheduledBoardDigest(
                        { boardId, widgets: chosen.widgets.map(widgetId => ({ widgetId })) }, machineId, accountLifetime, signal,
                    ) : undefined} /> : null}
            </FieldCardRowsContext.Provider>
            {props.widgets.length > 0 || removed.length > 0 ? <ItemGroup title={t('boards.widgets.group')}>
                {props.widgets.map(widget => {
                    const checked = value.widgets.includes(widget.id);
                    const unsendable = widget.reach === 'unsendable';
                    return <Item key={widget.id} testID={`board-digest.widget.${widget.id}`} title={widget.title}
                        subtitle={widget.reach === 'text' ? t('boards.digest.reasonText')
                            : widget.reach === 'unknown' ? t('boards.digest.reasonUnknown')
                                : unsendable ? t('boards.digest.reasonUnsendable') : undefined}
                        leftElement={<SelectionCheckGlyph state={checked && !unsendable ? 'checked' : 'unchecked'} />}
                        accessibilityRole="checkbox" accessibilityChecked={checked && !unsendable}
                        disabled={unsendable} showChevron={false} onPress={() => toggle(widget.id)} />;
                })}
                {removed.map(id => <Item key={id} testID={`board-digest.removed.${id}`} title={t('boards.digest.removedTitle')}
                    subtitle={t('boards.digest.removedSubtitle')} leftElement={<SelectionCheckGlyph state="unchecked" />}
                    accessibilityRole="checkbox" accessibilityChecked={false} disabled showChevron={false} />)}
            </ItemGroup> : null}
            {built.requiresDisclosure ? <FieldCardRowsContext.Provider value>
                <Item testID="board-digest.disclose" title={t('workflows.bi.digestDisclosure')} subtitle={t('boards.digest.disclosureRequired')}
                    leftElement={<SelectionCheckGlyph state={value.discloseToHome ? 'checked' : 'unchecked'} />}
                    accessibilityRole="checkbox" accessibilityChecked={value.discloseToHome} showChevron={false}
                    onPress={() => change({ discloseToHome: !value.discloseToHome })} />
            </FieldCardRowsContext.Provider> : null}
        </View>
    </ListPresentationProvider>;
}

const styles = StyleSheet.create((theme) => ({
    body: { gap: theme.space.s12 },
    footerNote: { color: theme.colors.text.secondary },
}));
