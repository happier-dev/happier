import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { deriveAutomationDefinitionDisplayV1 } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { FieldCardRowsContext, ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { describeAccountWorkflowLibraryRecord } from '@/components/workflows/library/workflowLibraryCollection';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { ScheduledQueryEstimateRows } from '@/components/workflows/triggers/ScheduledQueryEstimateRows';
import { buildTriggerDefinition } from '@/components/workflows/triggers/sessionTriggerForm';
import { SendToSelect } from '@/components/workflows/triggers/TriggerPopover';
import { formatNotificationSendTo } from '@/components/workflows/triggers/useNotificationSendToChoice';
import { useNotifyMeChannelOptions } from '@/components/workflows/triggers/useTriggerThenOptions';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalConfig, CustomModalInjectedProps } from '@/modal/types';
import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { useAutomation } from '@/sync/domains/state/storage';
import { addWorkflowTrigger, removeWorkflowTrigger, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { useActiveServerAccountScopeLifetime, useServerScopedMachineLabel } from '@/sync/store/hooks';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { CheckCareFields } from './CheckCareFields';
import { CheckLimitChart, CheckMessageCurve, CHECK_PLOT_HEIGHT_PHONE_PX, CHECK_PLOT_HEIGHT_PX } from './CheckLimitChart';
import { checkSentenceText, CheckSentence } from './CheckSentence';
import { CheckSettings } from './CheckSettings';
import { formatCheckDays, formatCheckNumber, formatCheckPeriod } from './checkFormat';
import { useCheckPreview, type CheckPreviewRead } from './useCheckPreview';
import { AT_ONCE, buildCheckMessage, buildViewCheckWrite, defaultCheckSchedule, NO_CHECK_DAYS, readCheckDays, readCheckGaps, readCheckUnit, readViewChecks, renderCheckMessage,
    suggestCheckLimit, suggestSecondLimit, type CheckCare, type CheckDays, type CheckSide, type ViewCheckMissing, type ViewCheckRecord, type ViewCheckValue } from './viewCheck';

type ViewCheckSheetProps = Readonly<{
    artifactId: string;
    /** What the opening place calls the View, for one whose own name can't be read. */
    name: string;
}>;
type WindowRecord = Extract<ViewCheckRecord, { kind: 'window' }>;

const ACCOUNT_INLINE = { scope: 'account_inline' } as const;
const MISSING = { limit: 'viewChecks.needsLimit', machine: 'viewChecks.needsMachine', schedule: 'viewChecks.needsSchedule', second_limit: 'viewChecks.secondLimitCloser' } as const satisfies Record<ViewCheckMissing, string>;
/** Below this many numbers, "it would have told you never" would say more than is known. */
const FEWEST_TELLING_PERIODS = 3;

export const VIEW_CHECK_SHEET = {
    webPlacement: 'top',
    chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
        dimensions: { size: 'md' }, testID: 'view-check' },
} as const satisfies Pick<CustomModalConfig, 'webPlacement' | 'chrome'>;

/** The bell of a saved Data View: a new check, or the ones it already has. */
export function showViewCheckSheet(props: ViewCheckSheetProps): void {
    Modal.show({ component: ViewCheckSheet, ...VIEW_CHECK_SHEET, props });
}

function ViewCheckSheet(props: ViewCheckSheetProps & CustomModalInjectedProps) {
    const lifetime = useActiveServerAccountScopeLifetime();
    // The sentence and the message call the number by the View's own name, wherever the window opens from.
    const [title] = useArtifactTitleProjections(lifetime?.scope ?? null, [props.artifactId], true, null, lifetime ?? undefined);
    const name = title || props.name;
    const read = useWorkflowTriggerSets(ACCOUNT_INLINE);
    const records = React.useMemo(() => readViewChecks(read.sets, props.artifactId), [read.sets, props.artifactId]);
    // null: not chosen yet; 'new': another check; otherwise the chosen one.
    const [chosen, choose] = React.useState<string | null>(null);
    // What the window opened with stands while the person edits it, whatever a later list read brings.
    const opened = React.useRef<WindowRecord | 'new' | null>(null);
    const only = records.length === 1 ? records[0]! : null;
    const picked = chosen === null ? only : records.find(({ set }) => set.automationId === chosen) ?? null;
    if (opened.current === null && read.status === 'ready' && title !== undefined) {
        if (chosen === 'new' || (chosen === null && records.length === 0)) opened.current = 'new';
        else if (picked?.kind === 'window') opened.current = picked;
    }
    if (opened.current === null) return <CheckList {...props} name={name} status={title === undefined && read.status === 'ready' ? 'loading' : read.status} retry={read.retry} records={records} onChoose={choose} />;
    const record = opened.current === 'new' ? null : opened.current;
    return <CheckWindow key={record?.set.automationId ?? 'new'} {...props} name={name} record={record} lifetime={lifetime}
        onNew={() => { opened.current = 'new'; choose('new'); }} />;
}

/** Several checks of one View, or one that only its own editor can show. */
function CheckList(props: ViewCheckSheetProps & CustomModalInjectedProps & Readonly<{
    status: 'loading' | 'ready' | 'failed';
    retry: () => void;
    records: readonly ViewCheckRecord[];
    onChoose: (automationId: string) => void;
}>) {
    const { setChrome, onClose, status, retry, name, records } = props;
    const router = useRouter();
    const gutter = useFlowSheetGutterPx();
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'list', title: status === 'ready' ? t('viewChecks.list') : t('viewChecks.open'),
            subtitle: status === 'ready' ? t('viewChecks.listLine', { name, count: records.length }) : name,
            footer: <ModalCardFooterActions cancel={{ onPress: onClose }} note={null}>
                {status === 'ready' ? <RoundButton testID="view-check.new" title={t('viewChecks.newCheck')} onPress={() => props.onChoose('new')} />
                    : status === 'failed' ? <RoundButton testID="view-check.retry" title={t('common.retry')} onPress={retry} /> : null}
            </ModalCardFooterActions> });
    }, [setChrome, onClose, status, retry, name, records.length, props.onChoose]);
    if (status !== 'ready') return <View style={{ paddingHorizontal: gutter }}>
        <SurfaceStateCard testID="view-check.list-state" kind={status === 'failed' ? 'error' : 'loading'} size="line"
            title={t(status === 'failed' ? 'viewChecks.loadFailed' : 'common.loading')} />
    </View>;
    return <ItemGroup header="none" surface="none">{records.map(record => {
        const { set } = record;
        const title = record.kind === 'window' && record.value.limit !== null
            ? checkSentenceText(name, record.value.side, record.value.limit) : describeAccountWorkflowLibraryRecord(set).name;
        const subtitle = joinHappierFacts(record.kind === 'other' ? t('viewChecks.otherCheck')
            : formatTriggerSummary(set.triggers[0]!), isCheckOn(set) ? null : t('viewChecks.paused'));
        return <Item key={set.automationId} testID={`view-check.record.${set.automationId}`} title={title} subtitle={subtitle}
            leftElement={<CheckBellGlyph />} onPress={() => {
                if (record.kind === 'window') { props.onChoose(set.automationId); return; }
                onClose();
                router.push({ pathname: '/workflows', params: { trigger: set.automationId,
                    ...(record.triggerId === null ? {} : { triggerId: record.triggerId }) } } as never);
            }} />;
    })}</ItemGroup>;
}

const isCheckOn = (set: ViewCheckRecord['set']) => set.enabled && set.triggers.some(trigger => trigger.enabled);

function CheckBellGlyph() {
    const { theme } = useUnistyles();
    return <Icon name="bell" size={18} color={theme.colors.text.secondary} />;
}

function defaultTexts(name: string, side: CheckSide, limit: number | null) {
    const shown = limit === null ? '…' : formatCheckNumber(limit);
    return { title: limit === null ? name : t('viewChecks.defaultTitle', { name, side, limit: shown }), words: t('viewChecks.messageWords', { side, limit: shown }).replace('….', '…') };
}

/** The number leads the message; the words after it are the person's to change. */
const messageOf = (words: string) => buildCheckMessage(value => t('viewChecks.message', { value, words }), t('viewChecks.value'));

/** Only what somebody wrote: words that just repeat the rule follow it. A message of another shape stays as it is until it is replaced. */
function readOwnTexts(name: string, { side, limit, title, message }: ViewCheckValue) {
    const usual = defaultTexts(name, side, limit);
    const { text } = message.document;
    const lead = messageOf('').document.text;
    const words = text.startsWith(lead) ? text.slice(lead.length) : null;
    return { title: title === usual.title ? null : title, words: words === usual.words ? null : words, kept: words === null ? message : null };
}

type CheckWindowProps = Pick<ViewCheckSheetProps, 'name'> & CustomModalInjectedProps & Readonly<{
    record: WindowRecord | null;
    lifetime: ReturnType<typeof useActiveServerAccountScopeLifetime>;
    onNew: () => void;
}>;

function CheckWindow(props: CheckWindowProps & Pick<ViewCheckSheetProps, 'artifactId'>) {
    return <CheckForm {...props} {...useCheckPreview(props.artifactId, props.lifetime)} />;
}

export function CheckForm(props: CheckWindowProps & Readonly<{ read: CheckPreviewRead; retry: () => void }>) {
    const { name, record, lifetime, setChrome, onClose, read, retry } = props;
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const gutter = useFlowSheetGutterPx();
    const phone = useDeviceType() === 'phone';
    const stored = record?.value ?? null;
    const [side, setSide] = React.useState<CheckSide>(stored?.side ?? 'below');
    // undefined: nobody chose a limit yet, so the window suggests one from the numbers.
    const [chosenLimit, setLimit] = React.useState<number | null | undefined>(stored?.limit);
    const periods = read.kind === 'ready' ? read.preview.series.periods : null;
    const suggested = React.useMemo(() => periods ? suggestCheckLimit(periods, side) : null, [periods, side]);
    const limit = chosenLimit === undefined ? suggested : chosenLimit;
    const texts = React.useMemo(() => defaultTexts(name, side, limit), [name, side, limit]);
    const [own, setOwn] = React.useState<ReturnType<typeof readOwnTexts>>(() => stored ? readOwnTexts(name, stored) : { title: null, words: null, kept: null });
    const [sendTo, setSendTo] = React.useState(stored?.sendTo ?? []);
    const [care, setCare] = React.useState(stored?.care ?? AT_ONCE);
    const [chosenWhen, setWhen] = React.useState(stored?.when ?? null);
    const source = read.source;
    const defaultWhen = React.useMemo(() => defaultCheckSchedule(source?.granularity ?? 'day'), [source?.granularity]);
    const when = chosenWhen ?? defaultWhen;
    const [enabled, setEnabled] = React.useState(record ? isCheckOn(record.set) : true);
    const [status, setStatus] = React.useState<string | null>(null);
    const [pending, setPending] = React.useState<'save' | 'stop' | 'undo' | null>(null);
    const [stopped, setStopped] = React.useState(false);
    const channels = useNotifyMeChannelOptions(true);
    const channelOptions = channels.result?.kind === 'ready' ? channels.result.options : [];
    const where = sendTo.length === 0 ? t('viewChecks.where') : sendTo.map(({ channelId, destination }) =>
        formatNotificationSendTo(channelOptions.find(option => option.value === channelId)?.label ?? channelId, destination)).join(', ');
    const lastRunAt = useAutomation(record?.set.automationId ?? '')?.lastRunAt ?? null;
    const machineId = read.machineId ?? record?.machineId ?? null;
    const machineName = useServerScopedMachineLabel(lifetime?.scope.serverId, machineId);

    const value = React.useMemo<ViewCheckValue>(() => ({ side, limit, title: own.title?.trim() ? own.title : texts.title,
        message: own.kept ?? messageOf(own.words?.trim() ? own.words : texts.words), sendTo, when, care }), [side, limit, own, texts, sendTo, when, care]);
    const built = React.useMemo(() => source ? buildViewCheckWrite(source, value, machineId) : null, [source, value, machineId]);
    const days = React.useMemo(() => read.kind === 'ready' && limit !== null ? readCheckDays(read.preview, side, limit, care) : NO_CHECK_DAYS, [read, side, limit, care]);
    const { told } = days;
    const unit = readCheckUnit(source?.granularity ?? 'day');
    const row = care.readings > 1 ? t('viewChecks.rowWords', { count: care.readings, unit }) : null;
    const daily = source === null || source.granularity === 'day' || source.granularity === 'week'
        || (typeof source.granularity === 'number' && source.granularity >= 86_400_000);
    const missing = read.kind === 'no_numbers' ? t('viewChecks.noNumbers') : built && !built.ready ? t(MISSING[built.missing]) : null;
    const change = React.useCallback(<Args extends readonly unknown[]>(set: (...args: Args) => void) => (...args: Args) => { setStatus(null); set(...args); }, []);
    const onSideChange = React.useMemo(() => change(setSide), [change]);
    const onCareChange = React.useMemo(() => change(setCare), [change]);
    const onLimitChange = React.useMemo(() => change((next: number | null) => setLimit(next)), [change]);
    const onSecondLimitChange = React.useMemo(() => change((secondLimit: number) => setCare(current => ({ ...current, secondLimit }))), [change]);

    const act = React.useCallback(async (kind: 'save' | 'stop' | 'undo', run: () => Promise<unknown>, fallback: string) => {
        setPending(kind);
        setStatus(null);
        try {
            await run();
            fireAndForget(sync.refreshAutomations());
            return true;
        } catch (error) {
            setStatus(resolveWorkflowProblemPresentation(error).message || fallback);
            return false;
        } finally {
            setPending(null);
        }
    }, []);
    const save = React.useCallback(async () => {
        if (!built?.ready) return;
        const { write } = built;
        const done = await act('save', () => {
            // A saved name can't follow a later limit, so it is the View's alone.
            if (!record) return addWorkflowTrigger({ ...write, display: deriveAutomationDefinitionDisplayV1({ title: name }) });
            const { enabled: _enabled, ...trigger } = write.trigger;
            return updateWorkflowTrigger({ automationId: record.set.automationId, triggerId: record.triggerId, expectedRevision: record.set.revision,
                patch: { target: write.target, project: write.project, trigger, enabled, executionTarget: write.executionTarget,
                    inputs: write.inputs } });
        }, t('viewChecks.saveFailed'));
        if (done) onClose();
    }, [built, act, record, name, enabled, onClose]);
    const stop = React.useCallback(async () => {
        if (!record) return;
        // One that has already looked keeps a history that a new one would not have, so it asks first.
        if (lastRunAt !== null && !await Modal.confirm(t('viewChecks.stopTitle'), t('viewChecks.stopBody'),
            { confirmText: t('viewChecks.stop'), destructive: true })) return;
        const done = await act('stop', () => removeWorkflowTrigger({ automationId: record.set.automationId }, { confirmed: true }), t('viewChecks.stopFailed'));
        if (!done) return;
        if (lastRunAt === null) setStopped(true); else onClose();
    }, [record, lastRunAt, act, onClose]);
    const undo = React.useCallback(async () => {
        // It comes back as it was stored, whatever has become of its numbers meanwhile.
        if (!record) return;
        const { target, project } = record.set;
        const trigger = buildTriggerDefinition({ when: record.value.when, enabled: isCheckOn(record.set), sessionId: null });
        if (!target || !project || !trigger) return;
        if (await act('undo', () => addWorkflowTrigger({ target, project, trigger, executionTarget: { kind: 'session' }, inputs: {},
            display: deriveAutomationDefinitionDisplayV1({ title: record.set.name ?? name }) }), t('viewChecks.saveFailed'))) onClose();
    }, [record, name, act, onClose]);

    React.useEffect(() => {
        if (stopped) {
            setChrome?.({ kind: 'card', header: 'question', screenKey: 'stopped', title: t('viewChecks.stopped', { name }), subtitle: t('viewChecks.stoppedLine'),
                footer: <ModalCardFooterActions note={null} status={status} statusTestID="view-check.status">
                    <RoundButton testID="view-check.undo" display="secondary" title={t('common.undo')} loading={pending === 'undo'} onPress={undo} />
                    <RoundButton testID="view-check.done" title={t('common.done')} onPress={onClose} />
                </ModalCardFooterActions> });
            return;
        }
        if (read.kind === 'no_numbers' && !record) {
            setChrome?.({ kind: 'card', header: 'question', screenKey: 'no-numbers', title: t('viewChecks.open'), subtitle: null,
                footer: <ModalCardFooterActions note={null}><RoundButton testID="view-check.done" title={t('common.close')} onPress={onClose} /></ModalCardFooterActions> });
            return;
        }
        // Reading the numbers isn't something the person must fix, and a second limit says at its field what is wrong.
        const line = status ?? (read.kind === 'loading' || (built && !built.ready && built.missing === 'second_limit') ? null : missing);
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'form', subtitle: null,
            title: <CheckSentence testID="view-check" name={name} side={side} limit={limit} row={row} onSideChange={onSideChange} onLimitChange={onLimitChange} />,
            footer: <ModalCardFooterActions cancel={{ onPress: onClose }} status={line} statusTestID="view-check.status"
                lead={line ? undefined : record ? <TextLinkButton testID="view-check.stop" size="meta" label={t('viewChecks.stop')} onPress={() => { void stop(); }} />
                    : <View style={styles.where}>
                        <Icon name="bell" size={14} color={theme.colors.text.secondary} />
                        <Text testID="view-check.where" variant="meta" numberOfLines={1} style={[styles.quiet, styles.whereWords]}>{where}</Text>
                    </View>} note={null}>
                <RoundButton testID="view-check.submit" title={t(record ? 'common.save' : 'viewChecks.start')} disabled={!built?.ready || pending !== null}
                    accessibilityHint={missing ?? undefined} loading={pending === 'save'} onPress={save} />
            </ModalCardFooterActions> });
    }, [setChrome, stopped, name, status, pending, undo, onClose, read.kind, built, missing, side, limit, row, onSideChange, onLimitChange, record, stop, where,
        save, styles, theme]);

    if (stopped) return null;
    const example = told.at(-1) ?? (limit === null ? undefined : periods?.at(-1));
    const trigger = buildTriggerDefinition({ when, enabled: true, sessionId: null });
    return <CorePluginUiPresentationScope><ListPresentationProvider value="page" pageInsets="contained" sectionRhythm="column">
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            <View style={styles.part}>
                <CheckNumbers read={read} retry={retry} phone={phone} name={name} side={side} limit={limit} care={care} days={days} daily={daily}
                    onLimitChange={onLimitChange} onSecondLimitChange={onSecondLimitChange}>
                    {read.kind === 'ready' && source ? <CheckCareFields preview={read.preview} unit={unit} side={side} limit={limit} care={care} phone={phone} onChange={onCareChange} /> : null}
                </CheckNumbers>
            </View>
            {read.kind === 'no_numbers' ? null : <>
                <View style={styles.part}>
                    <Text variant="heading" accessibilityRole="header" aria-level={2}>{t('viewChecks.then')}</Text>
                    <View style={phone ? styles.stack : styles.beside}>
                        {limit === null ? null : <CheckMessagePreview title={value.title} text={renderCheckMessage(value.message, example ? formatCheckNumber(example.value) : '…')}
                            label={told.length > 0 && example ? t('viewChecks.asOn', { date: formatCheckPeriod(example.period.from, daily, 'since') }) : t('viewChecks.asExample')}
                            curve={read.kind === 'ready' && example ? <CheckMessageCurve testID="view-check.message.curve" name={name} preview={read.preview} limit={limit} at={example.period.from} /> : null} />}
                        <View style={styles.fields}><FieldCardRowsContext.Provider value>
                            <FieldValueItem testID="view-check.title" fieldTestID="view-check.title.field" title={t('viewChecks.messageTitle')} accessoryLayout="stacked"
                                value={own.title ?? ''} committedValue={own.title ?? ''} allowEmpty placeholder={texts.title}
                                onDraftChange={title => setOwn(current => ({ ...current, title: title || null }))}
                                onCommit={title => setOwn(current => ({ ...current, title: title || null }))} />
                            <FieldValueItem testID="view-check.words" fieldTestID="view-check.words.field" title={t('viewChecks.messageText')} accessoryLayout="stacked"
                                value={own.words ?? ''} committedValue={own.words ?? ''} allowEmpty placeholder={own.kept ? renderCheckMessage(own.kept, '…') : texts.words}
                                onDraftChange={words => setOwn(current => ({ ...current, words: words || null, kept: words ? null : current.kept }))}
                                onCommit={words => setOwn(current => ({ ...current, words: words || null, kept: words ? null : current.kept }))} />
                            <SendToSelect testID="view-check.to" stackField selected={sendTo} machineId={machineId} onChange={next => setSendTo([...next])}
                                options={channelOptions}
                                failure={channels.result?.kind === 'failed'
                                    ? { message: resolveWorkflowProblemPresentation(channels.result.error).message, retry: channels.retry } : null} />
                            <Text variant="meta" style={styles.quiet}>{t('viewChecks.noAi')}</Text>
                        </FieldCardRowsContext.Provider></View>
                    </View>
                </View>
                <View>
                    <CheckSettings when={when} onWhenChange={setWhen} care={care} onCareChange={onCareChange} side={side} limit={limit} unit={unit}
                        looks={joinHappierFacts(trigger ? formatTriggerSummary(trigger) : null,
                            machineId ? t('viewChecks.computerLooks', { computer: machineName ?? t('viewChecks.thisComputer') }) : null)}
                        counted={periods?.some(period => period.sampleCount !== undefined) === true}
                        secondStart={limit === null ? null : suggestSecondLimit(periods ?? [], side, limit)}
                        enabled={record ? enabled : null} onEnabledChange={setEnabled}
                        cost={built?.ready ? <ScheduledQueryEstimateRows testIDPrefix="view-check" definition={built.write.target.definition} machineId={machineId} accountLifetime={lifetime} /> : null} />
                </View>
                {record ? <TextLinkButton testID="view-check.another" size="meta" label={t('viewChecks.newCheck')} onPress={props.onNew} /> : null}
            </>}
        </View>
    </ListPresentationProvider></CorePluginUiPresentationScope>;
}

/** The chart with its limit and the one sentence it comes down to. Its room stays the same while the numbers are read. */
function CheckNumbers(props: Readonly<{
    read: CheckPreviewRead;
    retry: () => void;
    phone: boolean;
    name: string;
    side: CheckSide;
    limit: number | null;
    care: CheckCare;
    days: CheckDays;
    daily: boolean;
    onLimitChange: (limit: number) => void;
    onSecondLimitChange: (limit: number) => void;
    children?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { read, limit, care, days, daily } = props;
    const { told } = days;
    const room = { minHeight: (props.phone ? CHECK_PLOT_HEIGHT_PHONE_PX : CHECK_PLOT_HEIGHT_PX) + 28 };
    if (read.kind === 'no_numbers') return <SurfaceStateCard testID="view-check.no-numbers" kind="empty" size="line" title={t('viewChecks.noNumbers')} />;
    if (read.kind === 'failed') return <View style={[styles.state, room]}>
        <SurfaceStateCard testID="view-check.not-read" kind="error" size="line" title={t('viewChecks.notRead')} reason={read.message ?? undefined}
            action={{ testID: 'view-check.read-again', label: t('common.retry'), onPress: props.retry }} />
    </View>;
    if (read.kind === 'loading') return <View style={[styles.state, room]}>
        <SurfaceStateCard testID="view-check.reading" kind="loading" size="line" title={t('common.loading')} />
    </View>;
    const { series: { periods }, previewRange } = read.preview;
    const known = periods.filter(({ period }) => period.to > previewRange.from);
    if (known.length === 0) return <Text testID="view-check.starts-now" variant="reading">{t('viewChecks.startsNow')}</Text>;
    const gaps = readCheckGaps(read.preview, days, care);
    const missing = formatCheckDays(gaps, daily);
    return <>
        <CheckLimitChart testID="view-check" name={props.name} preview={read.preview} side={props.side} limit={limit} secondLimit={care.secondLimit} days={days} daily={daily}
            phone={props.phone} onLimitChange={props.onLimitChange} onSecondLimitChange={props.onSecondLimitChange} />
        {props.children}
        <Text testID="view-check.would" variant="reading" accessibilityLiveRegion="polite">
            {told.length > 0 ? <View style={[styles.wouldRing, { borderColor: theme.colors.state.warning.textForeground }]} /> : null}
            {limit === null ? t('viewChecks.needsLimit') : known.length < FEWEST_TELLING_PERIODS ? t('viewChecks.tooFew')
                : t('viewChecks.would', { count: told.length, since: formatCheckPeriod(known[0]!.period.from, daily, 'since'), dates: formatCheckDays(told.map(({ period }) => period), daily) })}
            {missing === null ? null : ` ${t('viewChecks.missingBetween', { count: gaps.length, dates: missing })}`}
        </Text>
    </>;
}

/** The notice for a day it would have been sent: its title, its words and the line that led there. */
function CheckMessagePreview(props: Readonly<{ title: string; text: string; label: string; curve: React.ReactNode }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    return <View testID="view-check.message" style={styles.preview}>
        <Text variant="meta" style={styles.quiet}>{props.label}</Text>
        <View style={styles.notice}>
            <View style={styles.noticeHead}>
                <View style={styles.noticeMark}><Icon name="bell" size={14} color={theme.colors.surface.base} /></View>
                <View style={styles.noticeWords}>
                    <Text variant="body" emphasis="semiBold">{props.title}</Text>
                    <Text variant="meta" style={styles.quiet}>{props.text}</Text>
                </View>
            </View>
            {props.curve}
        </View>
    </View>;
}

const stylesheet = StyleSheet.create(theme => ({
    body: { gap: theme.space.s24 },
    part: { gap: theme.space.s12 },
    state: { justifyContent: 'center' },
    wouldRing: { width: 11, height: 11, borderRadius: 6, borderWidth: 2, marginRight: theme.space.s8 },
    beside: { flexDirection: 'row', gap: theme.space.s16 },
    stack: { gap: theme.space.s16 },
    fields: { flex: 1, minWidth: 0, gap: theme.space.s12 },
    preview: { flex: 1, minWidth: 0, gap: theme.space.s8 },
    notice: { gap: theme.space.s12, padding: theme.space.s12, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base, boxShadow: theme.colors.shadowLevels[3].boxShadow },
    noticeMark: { width: 24, height: 24, borderRadius: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.text.primary },
    noticeHead: { flexDirection: 'row', gap: theme.space.s10 },
    noticeWords: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    quiet: { color: theme.colors.text.secondary },
    where: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, flexShrink: 1, minWidth: 0 },
    whereWords: { flexShrink: 1 },
}));
