import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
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
import { resolveTriggerEditorHref } from '@/components/workflows/triggers/triggerEditorDestination';
import { formatNotificationSendTo } from '@/components/workflows/triggers/useNotificationSendToChoice';
import { useNotifyMeChannelOptions } from '@/components/workflows/triggers/useTriggerThenOptions';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalConfig, CustomModalInjectedProps } from '@/modal/types';
import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { usePrivateBrokerAvailable } from '@/sync/domains/plans/accountPlanResource';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useAutomation } from '@/sync/domains/state/storage';
import { readListedHostedDataViewDelivery } from '@/sync/domains/workflows/hostedDataViewDeliveryBroker';
import { addWorkflowTrigger, removeWorkflowTrigger, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { useActiveServerAccountScopeLifetime, useServerScopedMachineLabel } from '@/sync/store/hooks';
import { readInstalledBrokerClient } from '@/sync/runtime/installedBrokerClient';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { CheckCareFields } from './CheckCareFields';
import { CheckLimitChart, CheckMessageCurve, CHECK_PLOT_HEIGHT_PHONE_PX, CHECK_PLOT_HEIGHT_PX } from './CheckLimitChart';
import { checkSentenceText, CheckSentence } from './CheckSentence';
import { CheckSendTo } from './CheckSendTo';
import { CheckSettings } from './CheckSettings';
import { formatCheckDays, formatCheckNumber, formatCheckPeriod } from './checkFormat';
import type { MetricCheckIdentity } from './monitoringMetricChecks';
import { useCheckPreview, type CheckPreviewRead } from './useCheckPreview';
import { readHomeCheckChange, useHomeCheckSave, useOpenedHomeCheck } from './useHomeCheck';
import { AT_ONCE, buildCheckMessage, buildHomeCheckWrite, buildViewCheckWrite, defaultCheckSchedule, homeCheckSchedule, isCheckOn, NO_CHECK_DAYS, readCheckDays, readCheckGaps, readCheckUnit, readViewChecks, renderCheckMessage,
    suggestCheckLimit, suggestSecondLimit, type CheckCare, type CheckDays, type CheckSide, type ViewCheckMissing, type ViewCheckRecord, type ViewCheckValue } from './viewCheck';

type ViewCheckSelection = Readonly<MetricCheckIdentity & { accountLifetime: ServerAccountScopeLifetime }>;
export type ExistingViewCheckSheetEntry = Readonly<ViewCheckSelection & { artifactId: string; name?: string }>;

type ViewCheckSheetProps = Readonly<{
    artifactId: string;
    /** What the opening place calls the View, for one whose own name can't be read. */
    name?: string;
    existing?: ViewCheckSelection;
}>;
type WindowRecord = Extract<ViewCheckRecord, { kind: 'window' }>;

const ACCOUNT_INLINE = { scope: 'account_inline' } as const;
const MISSING = { limit: 'viewChecks.needsLimit', machine: 'viewChecks.needsMachine', schedule: 'viewChecks.needsSchedule', second_limit: 'viewChecks.secondLimitCloser' } as const satisfies Record<Exclude<ViewCheckMissing, 'too_often'>, string>;
/** Below this many numbers, "it would have told you never" would say more than is known. */
const FEWEST_TELLING_PERIODS = 3;

export const VIEW_CHECK_SHEET = {
    webPlacement: 'top',
    chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
        dimensions: { size: 'md' }, testID: 'view-check' },
} as const satisfies Pick<CustomModalConfig, 'webPlacement' | 'chrome'>;

/** The bell of a saved Data View: a new check, or the ones it already has. */
export function showViewCheckSheet(props: Readonly<{ artifactId: string; name: string }>): void {
    openViewCheckSheet(props);
}

/** An existing check from the Home where the person selected it. */
export function showExistingViewCheckSheet({ artifactId, name, ...existing }: ExistingViewCheckSheetEntry): void {
    if (!existing.accountLifetime.isCurrent()) return;
    openViewCheckSheet({ artifactId, name, existing });
}

function openViewCheckSheet(props: ViewCheckSheetProps): void {
    Modal.show({ component: ViewCheckSheet, ...VIEW_CHECK_SHEET, props });
}

function ViewCheckSheet(props: ViewCheckSheetProps & CustomModalInjectedProps) {
    const { artifactId, existing, onClose } = props;
    const activeLifetime = useActiveServerAccountScopeLifetime(existing === undefined);
    const lifetime = existing ? existing.accountLifetime : activeLifetime;
    // The usual bell reads the View's title. An addressed entry can use the title it already has.
    const [title] = useArtifactTitleProjections(lifetime?.scope ?? null, [artifactId], existing === undefined, null, lifetime ?? undefined);
    const name = title || props.name || t('viewChecks.value');
    const read = useWorkflowTriggerSets(existing ? { ...ACCOUNT_INLINE, automationIds: [existing.automationId] } : ACCOUNT_INLINE,
        existing?.accountLifetime);
    const records = React.useMemo(() => readViewChecks(read.sets, artifactId, readListedHostedDataViewDelivery), [read.sets, artifactId]);
    // null: not chosen yet; 'new': another check; otherwise the chosen one.
    const [chosen, choose] = React.useState<string | null>(null);
    // What the window opened with stands while the person edits it, whatever a later list read brings.
    const opened = React.useRef<WindowRecord | 'new' | null>(null);
    const routed = React.useRef(false);
    const router = useRouter();
    const only = records.length === 1 ? records[0]! : null;
    const listed = chosen === null ? only : records.find(({ set }) => set.automationId === chosen) ?? null;
    const picked = useOpenedHomeCheck(listed, artifactId, lifetime);
    const opening = listed !== null && picked === null;
    React.useEffect(() => {
        if (!existing || !existing.accountLifetime.isCurrent() || read.status !== 'ready'
            || picked?.kind !== 'other' || routed.current) return;
        routed.current = true;
        onClose();
        router.push(resolveTriggerEditorHref({ automationId: existing.automationId, triggerId: existing.triggerId,
            serverId: existing.accountLifetime.scope.serverId, scopeSessionId: picked.set.scopeSessionId }));
    }, [existing, read.status, picked, onClose, router]);
    const retired = existing ? !existing.accountLifetime.isCurrent() : false;
    const waitingForTitle = existing === undefined && title === undefined;
    if (!retired && opened.current === null && read.status === 'ready' && !waitingForTitle) {
        if (existing === undefined && (chosen === 'new' || (chosen === null && records.length === 0))) opened.current = 'new';
        else if (picked?.kind === 'window') opened.current = picked;
    }
    if (retired || opened.current === null) {
        const status = retired || (existing && read.status === 'ready' && !listed) ? 'failed'
            : read.status === 'ready' && (waitingForTitle || opening || existing) ? 'loading' : read.status;
        return <CheckList {...props} name={name} status={status} retry={retired ? undefined : read.retry}
            records={picked?.kind === 'other' ? records.map(record => record.set.automationId === picked.set.automationId ? picked : record) : records} onChoose={choose} />;
    }
    const record = opened.current === 'new' ? null : opened.current;
    return <CheckWindow key={record?.set.automationId ?? 'new'} {...props} name={name} record={record} lifetime={lifetime}
        onNew={existing ? undefined : () => { opened.current = 'new'; choose('new'); }} />;
}

/** Several checks of one View, or one that only its own editor can show. */
function CheckList(props: ViewCheckSheetProps & CustomModalInjectedProps & Readonly<{
    name: string;
    status: 'loading' | 'ready' | 'failed';
    retry?: () => void;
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
                    : status === 'failed' && retry ? <RoundButton testID="view-check.retry" title={t('common.retry')} onPress={retry} /> : null}
            </ModalCardFooterActions> });
    }, [setChrome, onClose, status, retry, name, records.length, props.onChoose]);
    if (status !== 'ready') return <View style={{ paddingHorizontal: gutter }}>
        <SurfaceStateCard testID="view-check.list-state" kind={status === 'failed' ? 'error' : 'loading'} size="line"
            title={t(status === 'failed' ? 'viewChecks.loadFailed' : 'common.loading')} />
    </View>;
    return <ItemGroup header="none" surface="none">{records.map(record => {
        const { set } = record;
        const title = record.kind === 'window' && record.value.limit !== null
            ? checkSentenceText(name, record.value.side, record.value.limit) : record.kind === 'sealed' ? name : describeAccountWorkflowLibraryRecord(set).name;
        const subtitle = joinHappierFacts(record.kind === 'other' ? t('viewChecks.otherCheck')
            : formatTriggerSummary(set.triggers[0]!), record.kind === 'sealed' || (record.kind === 'window' && record.looker === 'home') ? t('viewChecks.homeLooks') : null, isCheckOn(set) ? null : t('viewChecks.paused'));
        return <Item key={set.automationId} testID={`view-check.record.${set.automationId}`} title={title} subtitle={subtitle}
            leftElement={<CheckBellGlyph />} onPress={() => {
                if (record.kind !== 'other') { props.onChoose(set.automationId); return; }
                onClose();
                router.push({ pathname: '/workflows', params: { trigger: set.automationId,
                    ...(record.triggerId === null ? {} : { triggerId: record.triggerId }) } } as never);
            }} />;
    })}</ItemGroup>;
}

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

/** A check's message as it arrives, with the number it was about; its usual words unless somebody wrote others. */
export function checkMessageOf(own: ViewCheckValue['message'] | null, rule: Readonly<{ side: CheckSide; limit: string }> , value: string): string {
    return renderCheckMessage(own ?? messageOf(t('viewChecks.messageWords', rule)), value);
}

/** Only what somebody wrote: words that just repeat the rule follow it. A message of another shape stays as it is until it is replaced. */
function readOwnTexts(name: string, { side, limit, title, message }: ViewCheckValue) {
    const usual = defaultTexts(name, side, limit);
    const { text } = message.document;
    const lead = messageOf('').document.text;
    const words = text.startsWith(lead) ? text.slice(lead.length) : null;
    return { title: title === usual.title ? null : title, words: words === usual.words ? null : words, kept: words === null ? message : null };
}

type CheckWindowProps = Pick<ViewCheckSheetProps, 'artifactId' | 'existing'> & CustomModalInjectedProps & Readonly<{
    name: string;
    record: WindowRecord | null;
    lifetime: ServerAccountScopeLifetime | null;
    onNew?: () => void;
}>;

function CheckWindow(props: CheckWindowProps) {
    const { lifetime } = props;
    const { read, retry } = useCheckPreview(props.artifactId, lifetime);
    const homeKeepsChecks = usePrivateBrokerAvailable(lifetime?.scope.serverId, lifetime !== null);
    const sealed = useAccountEncryptionMode({ binding: lifetime }) === 'e2ee';
    const offered = React.useMemo(() => homeKeepsChecks ? read : { ...read, homeCanLook: false }, [read, homeKeepsChecks]);
    return <CheckForm {...props} read={offered} retry={retry} sealed={sealed} canApprove={readInstalledBrokerClient() !== null} />;
}

export function CheckForm(props: CheckWindowProps & Readonly<{
    read: CheckPreviewRead;
    retry: () => void;
    /** The Home of an encrypted Account knows neither the view nor its numbers, so its notice names none. */
    sealed: boolean;
    /** What the Home does needs an approval that only the desktop and phone apps can give. */
    canApprove: boolean;
}>) {
    const { artifactId, name, record, lifetime, setChrome, onClose, read, retry, sealed, canApprove } = props;
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const gutter = useFlowSheetGutterPx();
    const router = useRouter();
    const phone = useDeviceType() === 'phone';
    const stored = record?.value ?? null;
    const [side, setSide] = React.useState<CheckSide>(stored?.side ?? 'below');
    // undefined: nobody chose a limit yet, so the window suggests one from the numbers.
    const [chosenLimit, setLimit] = React.useState<number | null | undefined>(stored?.limit);
    const periods = read.kind === 'ready' ? read.preview.series.periods : null;
    const suggested = React.useMemo(() => periods ? suggestCheckLimit(periods, side) : null, [periods, side]);
    const limit = chosenLimit === undefined ? suggested : chosenLimit;
    const texts = React.useMemo(() => defaultTexts(name, side, limit), [name, side, limit]);
    const [own, setOwn] = React.useState<ReturnType<typeof readOwnTexts>>(() => record?.looker === 'computer' ? readOwnTexts(name, record.value) : { title: null, words: null, kept: null });
    const [sendTo, setSendTo] = React.useState(record?.looker === 'computer' ? record.value.sendTo : []);
    const [care, setCare] = React.useState(stored?.care ?? AT_ONCE);
    const [chosenWhen, setWhen] = React.useState(stored?.when ?? null);
    const source = read.source;
    const defaultWhen = React.useMemo(() => defaultCheckSchedule(source?.granularity ?? 'day'), [source?.granularity]);
    const machineId = read.machineId ?? (record?.looker === 'computer' ? record.machineId : null);
    const machineName = useServerScopedMachineLabel(lifetime?.scope.serverId, machineId) ?? t('viewChecks.thisComputer');
    // The Home tells the phone and the Inbox itself; another place to send to is only reached from a computer.
    const homeCanLook = read.homeCanLook && sendTo.length === 0;
    const [computerInstead, setComputerInstead] = React.useState(false);
    // A saved check stays with who looks for it.
    const home = record ? record.looker === 'home' : homeCanLook && !(computerInstead && machineId !== null);
    const ownWhen = chosenWhen ?? defaultWhen;
    const when = React.useMemo(() => home ? homeCheckSchedule(ownWhen) : ownWhen, [home, ownWhen]);
    const [enabled, setEnabled] = React.useState(record ? isCheckOn(record.set) : true);
    const [status, setStatus] = React.useState<string | null>(null);
    const [pending, setPending] = React.useState<'save' | 'stop' | 'undo' | null>(null);
    const [stopped, setStopped] = React.useState(false);
    const accountLifetime = props.existing?.accountLifetime;
    const channels = useNotifyMeChannelOptions(true, accountLifetime);
    const channelOptions = channels.result?.kind === 'ready' ? channels.result.options : [];
    // Every check tells the phone and the Inbox; the chosen places come on top.
    const further = sendTo.filter(({ channelId }) => channelId !== BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID).map(({ channelId, destination }) =>
        formatNotificationSendTo(channelOptions.find(option => option.value === channelId)?.label ?? channelId, destination));
    const where = further.length === 0 ? t('viewChecks.where') : [t('viewChecks.phone'), t('viewChecks.inbox'), ...further].join(', ');
    const lastRunAt = useAutomation(accountLifetime ? '' : record?.set.automationId ?? '')?.lastRunAt ?? null;
    // An addressed set's Run status need not be in the active Home's Automation projection.
    const confirmStop = accountLifetime !== undefined || lastRunAt !== null;

    const value = React.useMemo<ViewCheckValue>(() => ({ side, limit, title: own.title?.trim() ? own.title : texts.title,
        message: own.kept ?? messageOf(own.words?.trim() ? own.words : texts.words), sendTo, when, care }), [side, limit, own, texts, sendTo, when, care]);
    const byComputer = React.useMemo(() => source ? buildViewCheckWrite(source, value, machineId) : null, [source, value, machineId]);
    const byHome = React.useMemo(() => home && (source || record) ? buildHomeCheckWrite({ side, limit, when, care }) : null, [home, source, record, side, limit, when, care]);
    const built = home ? byHome : byComputer;
    const { add: addHome, change: changeHome } = useHomeCheckSave(artifactId, lifetime);
    const homeRecord = record?.looker === 'home' ? record : null;
    const changes = homeRecord && byHome?.ready ? readHomeCheckChange(homeRecord, byHome, enabled) : null;
    // What the Home does is what the person approved, and the old rule counts until they approve the new one.
    const asks = !changes?.needsApproval ? null : !changes.rule || !changes.on || !enabled ? t('viewChecks.approve')
        : homeRecord?.value.limit != null && homeRecord.value.limit !== limit ? t('viewChecks.approveLimit', { limit: formatCheckNumber(homeRecord.value.limit) }) : t('viewChecks.approveRule');
    const locked = homeRecord !== null && !canApprove;
    const days = React.useMemo(() => read.kind === 'ready' && limit !== null ? readCheckDays(read.preview, side, limit, care) : NO_CHECK_DAYS, [read, side, limit, care]);
    const { told } = days;
    const unit = readCheckUnit(source?.granularity ?? 'day');
    const row = care.readings > 1 ? t('viewChecks.rowWords', { count: care.readings, unit }) : null;
    const daily = source === null || source.granularity === 'day' || source.granularity === 'week'
        || (typeof source.granularity === 'number' && source.granularity >= 86_400_000);
    const missing = read.kind === 'no_numbers' ? t('viewChecks.noNumbers') : built && !built.ready && built.missing !== 'too_often' ? t(MISSING[built.missing]) : null;
    const edit = React.useCallback(<Args extends readonly unknown[]>(set: (...args: Args) => void) => (...args: Args) => { setStatus(null); set(...args); }, []);
    const onSideChange = React.useMemo(() => edit(setSide), [edit]);
    const onCareChange = React.useMemo(() => edit(setCare), [edit]);
    const onLimitChange = React.useMemo(() => edit((next: number | null) => setLimit(next)), [edit]);
    const onSecondLimitChange = React.useMemo(() => edit((secondLimit: number) => setCare(current => ({ ...current, secondLimit }))), [edit]);

    const act = React.useCallback(async (kind: 'save' | 'stop' | 'undo', run: () => Promise<unknown>, fallback: string) => {
        setPending(kind);
        setStatus(null);
        try {
            // Saying no to the review is no failure: the window stays as it is.
            if (await run() === false) return false;
            if (!accountLifetime) fireAndForget(sync.refreshAutomations());
            return true;
        } catch (error) {
            setStatus(resolveWorkflowProblemPresentation(error).message || fallback);
            return false;
        } finally {
            setPending(null);
        }
    }, [accountLifetime]);
    const save = React.useCallback(async () => {
        if (byHome?.ready) {
            if (await act('save', () => homeRecord ? changeHome(homeRecord, byHome, enabled) : addHome(byHome, name), t('viewChecks.saveFailed'))) onClose();
            return;
        }
        if (home || !byComputer?.ready) return;
        const { write } = byComputer;
        const done = await act('save', () => {
            // A saved name can't follow a later limit, so it is the View's alone.
            if (!record) return addWorkflowTrigger({ ...write, display: deriveAutomationDefinitionDisplayV1({ title: name }) }, { accountLifetime });
            const { enabled: _enabled, ...trigger } = write.trigger;
            return updateWorkflowTrigger({ automationId: record.set.automationId, triggerId: record.triggerId, expectedRevision: record.set.revision,
                patch: { target: write.target, project: write.project, trigger, enabled, executionTarget: write.executionTarget,
                    inputs: write.inputs } }, { accountLifetime });
        }, t('viewChecks.saveFailed'));
        if (done) onClose();
    }, [home, byHome, byComputer, homeRecord, addHome, changeHome, act, record, name, enabled, onClose, accountLifetime]);
    const stop = React.useCallback(async () => {
        if (!record) return;
        // One that has already looked keeps a history that a new one would not have, so it asks first.
        if (confirmStop && !await Modal.confirm(t('viewChecks.stopTitle'), t('viewChecks.stopBody'),
            { confirmText: t('viewChecks.stop'), destructive: true })) return;
        const done = await act('stop', () => removeWorkflowTrigger({ automationId: record.set.automationId },
            { confirmed: true, accountLifetime }), t('viewChecks.stopFailed'));
        if (!done) return;
        if (confirmStop) onClose(); else setStopped(true);
    }, [record, confirmStop, act, onClose, accountLifetime]);
    const undo = React.useCallback(async () => {
        // It comes back as it was stored, whatever has become of its numbers meanwhile.
        if (!record) return;
        if (record.looker === 'home') {
            const back = buildHomeCheckWrite(record.value);
            if (back.ready && await act('undo', () => addHome(back, record.set.name ?? name, isCheckOn(record.set)), t('viewChecks.saveFailed'))) onClose();
            return;
        }
        const { target, project } = record.set;
        const trigger = buildTriggerDefinition({ when: record.value.when, enabled: isCheckOn(record.set), sessionId: null });
        if (!target || !project || !trigger) return;
        if (await act('undo', () => addWorkflowTrigger({ target, project, trigger, executionTarget: { kind: 'session' }, inputs: {},
            display: deriveAutomationDefinitionDisplayV1({ title: record.set.name ?? name }) }, { accountLifetime }), t('viewChecks.saveFailed'))) onClose();
    }, [record, name, addHome, act, onClose, accountLifetime]);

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
        const line = status ?? (read.kind === 'loading' || (built && !built.ready && (built.missing === 'second_limit' || built.missing === 'too_often')) ? null : locked ? t('viewChecks.homeNeedsApp') : missing);
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'form', subtitle: null,
            title: <CheckSentence testID="view-check" name={name} side={side} limit={limit} row={row} onSideChange={onSideChange} onLimitChange={onLimitChange} />,
            footer: <ModalCardFooterActions cancel={{ onPress: onClose }} phoneCancel status={line} statusTestID="view-check.status"
                lead={line ? undefined : record ? <View style={styles.lead}>
                    {asks ? <View style={styles.where}>
                        <Icon name="shield-check" size={14} color={theme.colors.text.secondary} />
                        <Text testID="view-check.asks" variant="meta" style={[styles.quiet, styles.whereWords]}>{asks}</Text>
                    </View> : null}
                    <TextLinkButton testID="view-check.stop" size="meta" label={t('viewChecks.stop')} onPress={() => { void stop(); }} />
                </View>
                    : <View style={styles.where}>
                        <Icon name="bell" size={14} color={theme.colors.text.secondary} />
                        <Text testID="view-check.where" variant="meta" numberOfLines={1} style={[styles.quiet, styles.whereWords]}>{where}</Text>
                    </View>} note={null}>
                <RoundButton testID="view-check.submit" title={t(asks ? 'viewChecks.approveSave' : record ? 'common.save' : 'viewChecks.start')} disabled={!built?.ready || locked || pending !== null}
                    accessibilityHint={missing ?? undefined} loading={pending === 'save'} onPress={save} />
            </ModalCardFooterActions> });
    }, [setChrome, stopped, name, status, pending, undo, onClose, read.kind, built, missing, locked, asks, side, limit, row, onSideChange, onLimitChange, record, stop, where,
        save, styles, theme]);

    if (stopped) return null;
    // The Home writes the usual words; it keeps the name the check was made with. A sealed notice carries no number and no curve.
    const bare = home && sealed;
    const notice = !home ? value : bare ? { title: t('viewChecks.homeSealed'), message: null }
        : { title: defaultTexts(record?.set.name ?? name, side, limit).title, message: messageOf(texts.words) };
    const example = told.at(-1) ?? (limit === null ? undefined : periods?.at(-1));
    const trigger = buildTriggerDefinition({ when, enabled: true, sessionId: null });
    /** The Home reaches only the phone and the Inbox; every other place needs a computer. */
    const sendsFurther = !home || (!record && machineId !== null);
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
                        {limit === null ? null : <CheckMessagePreview title={notice.title} text={notice.message && renderCheckMessage(notice.message, example ? formatCheckNumber(example.value) : '…')}
                            label={told.length > 0 && example ? t('viewChecks.asOn', { date: formatCheckPeriod(example.period.from, daily, 'since') }) : t('viewChecks.asExample')}
                            curve={!bare && read.kind === 'ready' && example ? <CheckMessageCurve testID="view-check.message.curve" name={name} preview={read.preview} limit={limit} at={example.period.from} /> : null} />}
                        <View style={styles.fields}><FieldCardRowsContext.Provider value>
                            {home ? null : <><FieldValueItem testID="view-check.title" fieldTestID="view-check.title.field" title={t('viewChecks.messageTitle')} accessoryLayout="stacked"
                                value={own.title ?? ''} committedValue={own.title ?? ''} allowEmpty placeholder={texts.title}
                                onDraftChange={title => setOwn(current => ({ ...current, title: title || null }))}
                                onCommit={title => setOwn(current => ({ ...current, title: title || null }))} />
                            <FieldValueItem testID="view-check.words" fieldTestID="view-check.words.field" title={t('viewChecks.messageText')} accessoryLayout="stacked"
                                value={own.words ?? ''} committedValue={own.words ?? ''} allowEmpty placeholder={own.kept ? renderCheckMessage(own.kept, '…') : texts.words}
                                onDraftChange={words => setOwn(current => ({ ...current, words: words || null, kept: words ? null : current.kept }))}
                                onCommit={words => setOwn(current => ({ ...current, words: words || null, kept: words ? null : current.kept }))} /></>}
                            <CheckSendTo testID="view-check.to" selected={sendTo} machineId={machineId} onChange={next => setSendTo([...next])}
                                homeTells={home || (!record && read.homeCanLook && !computerInstead)}
                                options={sendsFurther ? channelOptions : null}
                                failure={sendsFurther && channels.result?.kind === 'failed'
                                    ? { message: resolveWorkflowProblemPresentation(channels.result.error).message, retry: channels.retry } : null} />
                            <Text variant="meta" style={styles.quiet}>{t('viewChecks.noAi')}</Text>
                        </FieldCardRowsContext.Provider></View>
                    </View>
                    {record && lifetime ? <TextLinkButton testID="view-check.workflow" size="body" icon="tree-structure" trailingIcon="caret-right" label={t('viewChecks.openWorkflow')} onPress={() => {
                        onClose();
                        router.push(resolveTriggerEditorHref({ automationId: record.set.automationId, serverId: lifetime.scope.serverId,
                            ...(record.triggerId === null ? {} : { triggerId: record.triggerId }) }));
                    }} /> : null}
                </View>
                <View>
                    <CheckSettings when={when} onWhenChange={next => setWhen(home ? { ...next, timezone: ownWhen.timezone } : next)} home={home}
                        tooOften={built?.ready === false && built.missing === 'too_often'}
                        instead={!record && homeCanLook && machineId !== null ? { computer: machineName, onChange: next => setComputerInstead(!next) } : null}
                        care={care} onCareChange={onCareChange} side={side} limit={limit} unit={unit}
                        looks={joinHappierFacts(trigger ? [formatTriggerSummary(trigger), ...(home && when.everyMs === undefined ? [when.timezone] : [])].join('\u00a0') : null,
                            // Who looks goes to the next line as a whole.
                            home ? t('viewChecks.homeLooks').replaceAll(' ', '\u00a0') : machineId ? t('viewChecks.computerLooks', { computer: machineName }) : null)}
                        counted={periods?.some(period => period.sampleCount !== undefined) === true}
                        secondStart={limit === null ? null : suggestSecondLimit(periods ?? [], side, limit)}
                        enabled={record ? enabled : null} onEnabledChange={setEnabled}
                        cost={byComputer?.ready ? <ScheduledQueryEstimateRows testIDPrefix="view-check" definition={byComputer.write.target.definition} machineId={machineId} accountLifetime={lifetime} /> : null} />
                </View>
                {record && props.onNew ? <TextLinkButton testID="view-check.another" size="meta" label={t('viewChecks.newCheck')} onPress={props.onNew} /> : null}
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
export function CheckMessagePreview(props: Readonly<{ title: string; text: string | null; label: string; curve: React.ReactNode }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    return <View testID="view-check.message" style={styles.preview}>
        <Text variant="meta" style={styles.quiet}>{props.label}</Text>
        <View style={styles.notice}>
            <View style={styles.noticeHead}>
                <View style={styles.noticeMark}><Icon name="bell" size={14} color={theme.colors.surface.base} /></View>
                <View style={styles.noticeWords}>
                    <Text variant="body" emphasis="semiBold">{props.title}</Text>
                    {props.text ? <Text variant="meta" style={styles.quiet}>{props.text}</Text> : null}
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
    lead: { gap: theme.space.s8, alignItems: 'flex-start', minWidth: 0 },
    where: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, flexShrink: 1, minWidth: 0 },
    whereWords: { flexShrink: 1 },
}));
