import * as React from 'react';
import { PausedPermissionLine } from '@/components/settings/account/standingPermissions/PausedPermissionLine';
import { usePausedTriggerIds } from '@/components/settings/account/standingPermissions/pausedPermissions';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { readServiceCheckRouteParams } from '@/components/projects/deployments/deploymentNavigation';
import { formatServiceCheckMoment } from '@/components/projects/deployments/formatServiceCheckMoment';
import { metricCheckAtReading, metricCheckByline, metricCheckCrossedLimit, MetricCheckActionsContext, metricCheckListFacts, metricCheckListRows, metricCheckLookAction, metricCheckPausedUntil, metricCheckReadingLimits, metricCheckState, metricCheckTitle, type MetricCheckListRow, type MetricCheckLook } from '@/components/projects/deployments/metricCheckRows';
import { ServiceCheckBars, type ServiceCheckBarCell } from '@/components/projects/deployments/ServiceCheckBars';
import { SERVICE_CHECK_ROW_BARS, serviceCheckStatusWord } from '@/components/projects/deployments/serviceCheckPresentation';
import { useMetricCheckNow, useMetricCheckRowActions } from '@/components/projects/deployments/useMetricCheckRowActions';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { PageHeaderMenu, type PageHeaderMenuIntent } from '@/components/ui/layout/PageHeaderEntityParts';
import { PageHeaderMarkIcon } from '@/components/ui/layout/PageHeaderMarkSlot';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { FactStrip } from '@/components/ui/lists/FactStrip';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { InlineStatus } from '@/components/ui/status/InlineStatus';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useWorkflowReferenceTitles } from '@/components/workflows/presentation/workflowReferenceOptions';
import { formatTriggerDispositionTitle, NO_COMPUTER_REASON } from '@/components/workflows/triggers/WorkflowTriggerRunHistory';
import { AutomationApiError } from '@/sync/api/automations/automationApiError';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import type { NotificationSendTo } from '@/components/workflows/triggers/sessionTriggerForm';
import { formatNotificationSendTo } from '@/components/workflows/triggers/useNotificationSendToChoice';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { resolveTriggerEditorHref } from '@/components/workflows/triggers/triggerEditorDestination';
import { useNotifyMeChannelOptions } from '@/components/workflows/triggers/useTriggerThenOptions';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readListedHostedDataViewDelivery } from '@/sync/domains/workflows/hostedDataViewDeliveryBroker';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { readInstalledBrokerClient } from '@/sync/runtime/installedBrokerClient';
import { useActiveServerAccountScopeLifetime, useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { useDeviceType } from '@/utils/platform/responsive';
import { admitInternalRouteHref } from '@/utils/path/routeUtils';
import type { AutomationTriggerDispositionEntryV1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { AutomationTriggerReferenceV1Schema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { CheckAskWhy } from './CheckAskWhy';
import { CheckComputerSends } from './CheckHomeSecret';
import { CheckImproveOffer } from './CheckImproveOffer';
import { CheckMessageCurve } from './CheckLimitChart';
import { CheckSendTo } from './CheckSendTo';
import { CheckLooksChart, CheckToldChart } from './CheckToldChart';
import { formatCheckNumber, formatCheckPeriod, readCheckPeriodMoment, sayNoticeHours, sayWithComputer } from './checkFormat';
import { CheckTells } from './CheckTells';
import { CheckTellsOthers } from './CheckTellsOthers';
import { SharedChecksOfChart } from './SharedCheckRows';
import type { HostedCheckNowSigner } from './monitoringCheckNow';
import { monitoringMetricCheckActions, readMetricCheckCompanionLook, useMonitoringMetricCheckHistory, useMonitoringMetricCheck, type MetricCheckReading, type MetricCheckRow } from './monitoringMetricChecks';
import { readCrossingEnd, readNumberCheckDays, readNumberCheckFacts } from './numberCheckFacts';
import { buildNumberCheckHref, readNumberCheckCrossing } from './numberCheckRoute';
import { checkMessageOf, readHomeSendTo, withHomeChannel } from './useCheckEdit';
import { useCheckResponseComputer, useNumberCheckInvestigation, type StartMetricCheckResponse } from './useMetricCheckLooks';
import { useOpenedHomeCheck } from './useHomeCheck';
import { readHomeCheckHolds, useHomeCheckLook } from './homeCheckLook';
import { NUMBER_CHECK_LOOKS, useNumberCheckLooks } from './useNumberCheckLooks';
import { readCheckedViewId, readComputerCheck, readHomeCheckImproveSetup, readViewChecks, type CheckUnit, type ViewCheckRecord } from './viewCheck';
import { CheckMessagePreview } from './ViewCheckSheet';

const m = 'projects.deployments.monitoring' as const;
const n = `${m}.metric` as const;
const DAYS = 30;
const RESULTS_FIRST = 5;
const RESULTS_MORE = 10;
const DAY_MS = 86_400_000;
/** The narrowest column a fact reads in at title size on one line, as on every check's page. */
const FACT_MIN_WIDTH_PX = 128;
const TONE_RANK = { unobserved: 0, unknownOnly: 1, up: 2, degraded: 3, down: 4 } as const satisfies Record<ServiceCheckBarCell['tone'], number>;
const NO_READINGS: readonly MetricCheckReading[] = Object.freeze([]);

const formatDay = (at: number) => formatWithCachedDateTimeFormatter(at, undefined, { month: 'long', day: 'numeric' });

/** One check of a number on its own page: what it reads, how that went, when it tells and how to change that. */
export function NumberCheckPage() {
    const params = useLocalSearchParams<Record<string, string | string[] | undefined>>();
    const address = readServiceCheckRouteParams(params);
    const active = useActiveServerAccountScopeLifetime(address?.serverId === undefined);
    const { binding } = useServerCredentialAccountScopeBinding(address?.serverId ?? null);
    const lifetime = address?.serverId === undefined ? active : binding;
    const presented = useLayoutPresentationActive();
    const { set, metric, status, hostedSigner, retry } = useMonitoringMetricCheck(address ?? null, lifetime, presented, true);
    if (metric && set && lifetime) return <SavedNumberCheck key={metric.key} metric={metric} set={set} lifetime={lifetime} presented={presented} hostedSigner={hostedSigner} crossing={readNumberCheckCrossing(params)} />;
    return <ItemList testID="number-check.page">
        <MainScreenHeader testID="number-check.header" title={t('projects.deployments.services.checkPageTitle')} alwaysShowTitle />
        {status === 'unavailable' ? <SurfaceStateCard testID="number-check.failed" kind="error" title={t('viewChecks.loadFailed')} action={{ label: t('common.retry'), onPress: retry }} />
            : address && status === 'loading' ? <ItemGroup surface="none" testID="number-check.loading"><SkeletonRows rows={4} /></ItemGroup>
                : <EmptyState testID="number-check.missing" layout="page" scene="noMatch" title={t('projects.deployments.services.checkMissingTitle')}
                    subtitle={t('projects.deployments.services.checkMissingBody')} />}
    </ItemList>;
}

function SavedNumberCheck(props: Readonly<{ metric: MetricCheckRow; set: WorkflowTriggerSetV1; lifetime: ServerAccountScopeLifetime; presented: boolean; hostedSigner: HostedCheckNowSigner | null; crossing: number | null }>) {
    const { metric, set, lifetime, presented, hostedSigner } = props;
    const { automationId, triggerId } = metric;
    const keyPaused = usePausedTriggerIds(metric.looker === 'home' && presented ? lifetime : null).has(triggerId);
    const checkRef = React.useMemo(() => AutomationTriggerReferenceV1Schema.parse({ automationId, triggerId }), [automationId, triggerId]);
    const { serverId } = lifetime.scope;
    const router = useRouter();
    const shown = React.useMemo(() => [metric], [metric]);
    const history = useMonitoringMetricCheckHistory(lifetime, shown, presented);
    const looks = useNumberCheckLooks(metric, lifetime, history.get(metric.key) ?? NO_READINGS, presented, props.crossing);
    const viewId = readCheckedViewId(set);
    const listed = React.useMemo(() => viewId
        ? readViewChecks([set], viewId, readListedHostedDataViewDelivery).find(check => check.triggerId === triggerId) ?? null : null, [set, viewId, triggerId]);
    const charted = useOpenedHomeCheck(listed, viewId ?? '', lifetime);
    const record = React.useMemo(() => set && viewId === null ? readComputerCheck(set) : charted, [set, viewId, charted]);
    const [viewTitle] = useArtifactTitleProjections(lifetime.scope, viewId ? [viewId] : [], viewId !== null, null, lifetime);
    const name = metric.name ?? viewTitle ?? null;
    // What a check of the Home starts stands in a Workflow of its own, which says whether that is something of the person's.
    const companion = useWorkflowTriggerSets(viewId ? { homeViewCheckSource: checkRef } : null, lifetime, { demanded: presented });
    const companionLook = React.useMemo(() => readMetricCheckCompanionLook(companion.sets, checkRef), [companion.sets, checkRef]);
    const started = useHomeCheckLook(companionLook ? checkRef : null, lifetime, companion);
    const looksInto = companionLook ?? metric.looksInto;
    const startedLook = started.kind === 'ready' ? started.look : null;
    const holds = startedLook ? readHomeCheckHolds(startedLook) : undefined;
    const ownRef = startedLook?.ownWorkflow?.workflowRef;
    const ownRuns = ownRef !== undefined || (startedLook?.savedResponse !== undefined && startedLook.savedResponse.kind !== 'prompt');
    const named = React.useMemo(() => {
        const look = looksInto && holds
            ? { ...looksInto, holds, ...(ownRuns ? { own: true as const } : {}), ...(ownRef === undefined ? {} : { workflowRef: ownRef }) }
            : looksInto;
        return { ...metric, name, ...(look ? { looksInto: look } : {}) };
    }, [metric, name, looksInto, holds, ownRuns, ownRef]);
    const read = React.useMemo(() => new Map([[metric.key, looks.readings]]), [metric.key, looks.readings]);
    const investigation = useNumberCheckInvestigation(named, looks, props.crossing, lifetime, presented);
    const currentLook = props.crossing === null ? investigation.look : undefined;
    const responseComputer = useCheckResponseComputer(serverId, investigation.startResponse ? startedLook?.machineId ?? null : null);
    const row = React.useMemo(() => metricCheckListRows(lifetime.scope, [named], read,
        currentLook ? new Map([[metric.key, currentLook]]) : undefined)[0]!, [lifetime, named, read, metric.key, currentLook]);
    const byComputer = record?.kind === 'window' && record.looker === 'computer' ? record : null;
    const machine = useServerScopedMachineLabel(serverId, byComputer?.machineId ?? null);
    const furtherComputer = useServerScopedMachineLabel(serverId, startedLook?.machineId ?? null);
    const further = React.useMemo(() => startedLook?.sendTo?.length ? { sendTo: startedLook.sendTo, computer: furtherComputer ?? t('viewChecks.thisComputer') } : undefined, [startedLook, furtherComputer]);
    const channels = useNotifyMeChannelOptions((byComputer !== null && byComputer.value.sendTo.length > 0) || further !== undefined, lifetime);
    const sealed = useAccountEncryptionMode({ binding: lifetime }) === 'e2ee' && metric.looker === 'home';
    const actions = React.useMemo(() => {
        const checks = monitoringMetricCheckActions(lifetime, hostedSigner);
        // A computer's check of a saved View is changed in the window it was made in, too.
        return viewId === null ? checks : { ...checks, open: async () => {
            const { showExistingViewCheckSheet } = await import('./ViewCheckSheet');
            showExistingViewCheckSheet({ artifactId: viewId, automationId, triggerId, accountLifetime: lifetime, ...(name === null ? {} : { name }) });
        } };
    }, [lifetime, hostedSigner, viewId, automationId, triggerId, name]);
    return <MetricCheckActionsContext.Provider value={actions}>
        <NumberCheckDetail row={row} looks={looks} crossing={props.crossing}
            keyPause={keyPaused ? <PausedPermissionLine testID="number-check-key-pause"
                automationId={automationId} triggerId={triggerId} accountLifetime={lifetime} /> : undefined}
            crossingLook={props.crossing === null ? undefined : investigation.look} crossingRefusal={investigation.refusal}
            startResponse={investigation.startResponse} responseRun={investigation.responseRun} responseComputer={responseComputer}
            onOpenCrossing={crossing => router.push(buildNumberCheckHref({ automationId, triggerId, serverId, crossing }))}
            record={record} further={further} sealed={sealed} viewTitle={viewId ? viewTitle ?? metricCheckTitle(named) : null} looker={machine}
            channelOptions={channels.result?.kind === 'ready' ? channels.result.options : []}
            lifetime={lifetime} change={viewId ? { artifactId: viewId, lifetime, canApprove: readInstalledBrokerClient() !== null } : null}
            others={viewId ? <><CheckTellsOthers checkRef={checkRef} scope={lifetime.scope} />
                <SharedChecksOfChart artifactId={viewId} name={viewTitle ?? metricCheckTitle(named)} scope={lifetime.scope} /></> : null}
            onOpenView={viewId ? () => router.push(artifactViewRoute(viewId, { serverId })) : null}
            onOpenLook={route => router.push(admitInternalRouteHref(route))} onOpenWorkflow={() => router.push(resolveTriggerEditorHref({ automationId, triggerId, serverId }))} />
    </MetricCheckActionsContext.Provider>;
}

/** The page itself, on facts somebody else read. A check its window can show is changed here in place, as there. */
export function NumberCheckDetail(props: Readonly<{
    row: MetricCheckListRow;
    looks: Pick<ReturnType<typeof useNumberCheckLooks>, 'loaded' | 'complete' | 'reached' | 'reading' | 'failed' | 'read'>;
    /** The crossing it is opened at, by the end of its period; null for the check as it stands. */
    crossing: number | null;
    onOpenCrossing: (crossing: number) => void;
    /** What the check says about itself; null where the check was written elsewhere or can't be opened here. */
    record: ViewCheckRecord | null;
    /** Who asks an Agent about the number, also where the check itself isn't changed here. */
    lifetime: ServerAccountScopeLifetime | null;
    /** Where changing it in place is saved; null where only its own editor can. */
    change: Pick<React.ComponentProps<typeof CheckTells>, 'artifactId' | 'lifetime' | 'canApprove'> | null;
    /** An encrypted Account's Home: its message names no number. */
    sealed: boolean;
    viewTitle: string | null;
    /** The computer that looks; null when the Home does. */
    looker: string | null;
    channelOptions: React.ComponentProps<typeof CheckSendTo>['options'];
    /** The places a computer sends to for a check of the Home. */
    further?: Readonly<{ sendTo: readonly NotificationSendTo[]; computer: string }>;
    /** Who else is told, and what other people keep on the same chart. */
    others?: React.ReactNode;
    keyPause?: React.ReactNode;
    onOpenView: (() => void) | null;
    onOpenWorkflow: () => void;
    /** The Agent's own work on the crossing. */
    crossingLook?: MetricCheckLook;
    crossingRefusal?: AutomationTriggerDispositionEntryV1;
    /** Starts what the crossing should have started, had its computer been on. */
    startResponse?: StartMetricCheckResponse;
    /** The Run of the crossing, also before it says anything of its own. */
    responseRun?: MetricCheckLook['route'];
    responseComputer?: ReturnType<typeof useCheckResponseComputer>;
    onOpenLook: (route: MetricCheckLook['route']) => void;
    nowMs?: number;
}>) {
    const { row, looks, crossingLook } = props;
    const { metric, readings, look } = row;
    // Only the message goes on to further places: nobody looks into it and nothing else runs.
    const onlySends = metric.looksInto?.holds === 'message';
    const follows = onlySends ? undefined : metric.looksInto;
    const ownRef = follows?.workflowRef;
    const ownRefs = React.useMemo(() => ownRef === undefined ? [] : [ownRef], [ownRef]);
    const ownTitle = useWorkflowReferenceTitles(ownRefs, ownRef !== undefined, props.lifetime)(ownRef ?? '') ?? t('viewChecks.ownThing');
    const styles = stylesheet;
    const nowMs = props.nowMs ?? Date.now();
    /** A result of today says so: its clock time alone would name no day. */
    const lookedAt = (at: number) => [...(new Date(at).toDateString() === new Date(nowMs).toDateString() ? [t(`${m}.today`)] : []), formatServiceCheckMoment(at, nowMs)].join(', ');
    const phone = useDeviceType() === 'phone';
    const { theme } = useUnistyles();
    const [noLook, setNoLook] = React.useState<string | null>(null);
    const { crossingRefusal, startResponse, responseComputer } = props;
    const [start, setStart] = React.useState<Readonly<{ refusalId: string; failed: StartRefusal | null }> | null>(null);
    const refusedStart = start !== null && start.refusalId === crossingRefusal?.id ? start : null;
    const shownCrossing = React.useRef<number | null | undefined>(undefined);
    React.useEffect(() => {
        shownCrossing.current = props.crossing;
        return () => { shownCrossing.current = undefined; };
    }, [props.crossing]);
    const startNow = async (refusal: AutomationTriggerDispositionEntryV1, begin: StartMetricCheckResponse) => {
        const startedAt = shownCrossing.current;
        const say = (failed: StartRefusal | null) => setStart({ refusalId: refusal.id, failed });
        say(null);
        try {
            const result = await begin();
            if (result.kind !== 'run') { say(describeStartRefusal(refusal, result, responseComputer?.name ?? null, onlySends)); return; }
            setStart(null);
            // Somebody who went on meanwhile stays where they are.
            if (shownCrossing.current === startedAt) props.onOpenLook(result.route);
        } catch (error) {
            // The Home keeps no reading for it any more, for example since the Account's encryption was changed.
            say(error instanceof AutomationApiError && error.status === 404 ? { title: t(onlySends ? 'viewChecks.sendGone' : 'viewChecks.startGone'), gone: true }
                : { title: resolveWorkflowProblemPresentation(error).message });
        }
    };
    const now = useMetricCheckNow(metric);
    const rowActions = useMetricCheckRowActions(row, setNoLook);
    const [shown, setShown] = React.useState(RESULTS_FIRST);
    const [factsWidth, setFactsWidth] = React.useState<number | null>(null);
    const title = metricCheckTitle(metric);
    const last = readings.at(-1);
    const compared = metricCheckReadingLimits(metric, last);
    const limit = compared.kind === 'available' ? compared.value[0] ?? null : null;
    const sided = limit && limit.direction !== 'either' ? { side: limit.direction, limit: formatCheckNumber(limit.value) } : null;
    const facts = React.useMemo(() => readNumberCheckFacts(readings.slice(-NUMBER_CHECK_LOOKS), limit), [readings, limit]);
    const listed = metricCheckListFacts(row);
    const bars = React.useMemo(() => readings.length <= SERVICE_CHECK_ROW_BARS
        ? [...metricCheckListFacts({ ...row, readings: [] }).recent.bars.map(bar => ({ ...bar, key: `earlier:${bar.key}` })), ...listed.recent.bars]
        : [...metricCheckListFacts({ ...row, readings: readings.slice(0, -SERVICE_CHECK_ROW_BARS) }).recent.bars, ...listed.recent.bars], [row, readings, listed.recent.bars]);
    const days = React.useMemo(() => readNumberCheckDays(bars, bar => TONE_RANK[bar.tone], DAYS, nowMs), [bars, nowMs]);
    const unitText = metric.unit.kind === 'available' ? metric.unit.value : null;
    const numberText = (value: number) => [formatCheckNumber(value), unitText].filter(Boolean).join(' ');
    const word = (check: MetricCheckRow, reading?: MetricCheckReading) => metricCheckState(check, reading)?.label ?? serviceCheckStatusWord('up');
    /** What one look found, in the words its row in Monitoring uses. */
    const found = (reading: MetricCheckReading) => word(metricCheckAtReading(metric, reading), reading);
    const wordAt = new Map(readings.map(reading => [reading.at, found(reading)]));
    const cell = (bar: (typeof bars)[number]): ServiceCheckBarCell => ({ key: bar.key, tone: bar.tone,
        label: bar.observedAt === null ? t('projects.deployments.healthNotChecked') : formatServiceCheckMoment(bar.observedAt, nowMs),
        ...(bar.observedAt === null ? {} : { valueLabel: wordAt.get(bar.observedAt) }) });
    const { kind } = metric.state;
    const past = kind === 'crossed' || kind === 'crossed_second_limit';
    const unread = kind === 'source_not_reachable';
    const paused = kind === 'paused';
    const stopped = kind === 'stopped';
    const readyToSaveAgain = props.change !== null && props.record?.kind === 'window'
        && props.record.looker === 'home' && props.record.rearm !== undefined;
    const improveLimit = metricCheckCrossedLimit(metric, metric.limits);
    const waiting = looks.loaded && last === undefined && kind === 'unavailable';
    const kept = readRule(props.record, facts.unit);
    const sendTo = [...(kept?.sendTo ?? []), ...(props.further?.sendTo ?? [])];
    const places = withHomeChannel(props.channelOptions?.filter(option => sendTo.some(({ channelId }) => channelId === option.value)) ?? [], sendTo);
    const furtherNames = (props.further?.sendTo ?? []).flatMap(({ channelId, destination }) => {
        const label = places.find(({ value }) => value === channelId)?.label;
        return label === undefined ? [] : [formatNotificationSendTo(label, destination)];
    });
    const sent = facts.lastTold;
    const opened = props.crossing === null ? null : readings.filter(reading => readCrossingEnd(reading) === props.crossing).at(-1) ?? null;
    const openedNotice = typeof opened?.told === 'object' ? opened.told : null;
    const openedLimit = openedNotice?.curve?.limit;
    /** The message above already says how it stands; what an Agent made of that is still news. */
    const saidAbove = opened !== null && opened === last && !look;
    const seeking = props.crossing !== null && !opened && !looks.reached;
    const since = facts.since === null ? null : formatDay(facts.since);
    const nextLookAt = props.keyPause ? null : metric.nextLookAt ?? null;
    const again = !past && !unread && !paused && !stopped && nextLookAt !== null && nextLookAt > nowMs ? looksNext(nextLookAt, nowMs, last === undefined) : null;
    const pausedUntil = metricCheckPausedUntil(metric);
    // Past its limit or unread, the notice above says what there is to say.
    const happened = past || unread ? null : paused && last ? [`${pausedUntil ?? word(metric)}.`, t('viewChecks.lastLookAt', { time: formatServiceCheckMoment(last.at, nowMs) })].join(' ')
        : since === null ? null : facts.told > 0 ? t('viewChecks.toldSince', { count: facts.told, since })
        : t('viewChecks.quietFor', { count: facts.looks, unit: facts.unit, since });
    // Until older looks are read, the first bar is only the first one shown.
    const firstBar = !looks.loaded ? '' : last === undefined ? t('viewChecks.noneYet')
        : readings.length >= NUMBER_CHECK_LOOKS ? t('viewChecks.checksAgo', { count: NUMBER_CHECK_LOOKS }) : looks.complete && since ? t('viewChecks.firstLook', { date: since }) : since ?? '';
    const lastBar = waiting ? t(`${m}.waiting`) : !looks.loaded ? '' : last ? found(last) : word(metric);
    const strip = [
        { key: 'latest', label: title, value: listed.valueText ?? '—', ...(sided ? { detail: t('viewChecks.latestLimit', sided) } : facts.sealed ? { detail: t(`${n}.notHere`) } : {}) },
        { key: 'average', label: t(`${m}.average`), value: facts.counted.average === null ? '—' : numberText(facts.counted.average),
            ...(facts.counted.count > 0 ? { detail: t(`${m}.averageDetail`, { count: facts.counted.count }) } : {}) },
        { key: 'told', label: t('viewChecks.toldYou'), value: looks.loaded ? t('viewChecks.toldCount', { count: facts.told }) : '—', ...(since ? { detail: t('viewChecks.since', { date: since }) } : {}) },
        { key: 'within', label: t('viewChecks.within'), value: listed.uptimePercent === null ? '—' : `${listed.uptimePercent}%`, detail: t(`${m}.uptimeDays`) },
    ];
    // A check that looks every hour fills its bars in a few days: the days before those aren't days without a check.
    const daysKnown = looks.complete || (facts.since !== null && nowMs - facts.since >= (DAYS - 1) * DAY_MS);
    const firstDay = days.findIndex(({ bar }) => bar !== null);
    const summary = formatTriggerSummary(metric.trigger);
    const looksWhen = joinHappierFacts(summary, props.looker ? t('viewChecks.computerLooks', { computer: props.looker }) : metric.looker === 'home' ? t('viewChecks.homeLooks') : null);
    const act = (id: string) => rowActions.secondaryActions?.some(action => action.id === id) ? (anchorRef?: React.RefObject<View | null>) => rowActions.onSecondaryAction?.(id, { anchorRef }) : null;
    const lookNow = act('check-now');
    const change = act('change');
    const goOn = act('resume');
    const pause = act('pause');
    const pressable = change ? { onPress: () => change() } : { mode: 'info' as const };
    const pausedRow = React.useRef<View>(null);
    const workflowAction = { id: 'workflow', icon: 'tree-structure' as const, testID: 'number-check.menu.workflow', title: t('viewChecks.openWorkflow'), onSelect: props.onOpenWorkflow };
    const menuActions = (rowActions.secondaryActions ?? []).map(({ id, label, subtitle, disabled, destructive }) => ({ id, icon: ACTION_ICONS[id], testID: `number-check.menu.${id}`, title: label, subtitle: typeof subtitle === 'function' ? subtitle() : subtitle, disabled, destructive,
            onSelect: (intent?: PageHeaderMenuIntent) => { rowActions.onSecondaryAction?.(id, { anchorRef: intent?.anchor?.kind === 'view' ? intent.anchor.ref : undefined }); } }));
    // Its rows below change it, so the menu needn't; stopping stands last.
    const menu = <PageHeaderMenu triggerTestID="number-check.menu" actions={[...menuActions.filter(({ id }) => id !== 'change' && id !== 'stop'), workflowAction, ...menuActions.filter(({ id }) => id === 'stop')]} />;
    const meta = (text: string, testID?: string) => <Text testID={testID} variant="meta" style={styles.quiet}>{text}</Text>;
    const { lifetime } = props;
    // Found out why: the same number can now be improved. An experiment that already ran has its own way on.
    const improve = past && look?.state === 'looked' && !look.improves && !look.own && lifetime ? <CheckImproveOffer testID="number-check.improve" size="small" lifetime={lifetime} evidence={look.route}
        setup={readHomeCheckImproveSetup({ name: title, side: improveLimit?.direction ?? 'either', limit: improveLimit?.value ?? null, unit: unitText ?? undefined })}
        reading={last?.value.kind === 'available' ? last.value.value : undefined} /> : null;
    // Nobody looks into it by itself, so the person can ask.
    const askWhy = past && last && !look && !follows && lifetime ? <CheckAskWhy testID="number-check.ask" lifetime={lifetime} id={`${metric.key}:${last.at}`} name={title}
        sentence={[title, word(metric, last), last.value.kind === 'available' ? numberText(last.value.value) : null, metricCheckByline(row)].filter(Boolean).join('. ')}
        curve={(typeof last.told === 'object' ? last.told.curve : undefined) ?? facts.curve}
        route={buildNumberCheckHref({ automationId: metric.automationId, triggerId: metric.triggerId, serverId: row.scope.serverId, crossing: readCrossingEnd(last) ?? undefined })} /> : null;
    return <CorePluginUiPresentationScope><ItemList testID="number-check.page">
        <MainScreenHeader testID="number-check.header" title={title} alwaysShowTitle leading={<PageHeaderMarkIcon name="pulse" />}
            description={sided ? t('viewChecks.tellsYou', { name: title, ...sided, row: kept?.row ?? null }) : metricCheckByline(row)}
            actions={lookNow && !phone ? <View style={styles.actions}>
                <RoundButton testID="number-check.check-now" display="secondary" title={t('projects.deployments.services.checkNow')} loading={now.looking}
                    leading={<Icon name="arrow-clockwise" size={16} color={theme.colors.text.primary} />} onPress={() => lookNow()} />
                {menu}
            </View> : menu} />
        {opened ? <ItemGroup surface="none" testID="number-check.crossing"><View style={[styles.aligned, styles.beside]}>
            <CheckMessagePreview title={openedNotice?.title ?? t('viewChecks.homeSealed')} text={openedNotice?.body ? sayNoticeHours(openedNotice.body, openedNotice.curve) : null}
                label={joinHappierFacts(t('viewChecks.asOn', { date: sayReadOn(opened, facts.unit) }), openedLimit ? t('viewChecks.limitMark', { side: openedLimit.side, limit: formatCheckNumber(openedLimit.value) }) : null) ?? ''}
                curve={openedNotice?.curve && openedNotice.curve.points.length > 1 ? <CheckToldChart testID="number-check.crossing.chart" name={title} curve={openedNotice.curve} phone={phone}
                    onPress={props.onOpenView ?? props.onOpenWorkflow} /> : null} />
        </View></ItemGroup> : seeking ? looks.failed ? <ItemGroup surface="none"><View style={styles.aligned}><SurfaceStateCard testID="number-check.crossing-failed" kind="error" size="line" title={t('viewChecks.notRead')}
            action={{ label: t('common.retry'), onPress: () => void looks.read(NUMBER_CHECK_LOOKS) }} /></View></ItemGroup>
            : <ItemGroup surface="none" testID="number-check.crossing-loading">{/* As high as the message with its chart, or the short one without. */}<SkeletonRows rows={facts.sealed ? 1 : 5} /></ItemGroup> : null}
        {crossingLook ? <PageNotice testID="number-check.crossing-look" tone="neutral" iconName={crossingLook.own ? 'play' : 'eye'}
            title={crossingLook.words} description={crossingLook.own?.returned ?? undefined} action={{ testID: 'number-check.look',
                label: metricCheckLookAction(crossingLook),
                onPress: () => props.onOpenLook(crossingLook.route) }} /> : null}
        {!crossingLook && !onlySends && props.crossing !== null && props.responseRun ? <PageNotice testID="number-check.response" tone="neutral" iconName="play"
            title={t('automations.detail.runMeta.dispatchState.started')}
            action={{ testID: 'number-check.open-response', label: t('common.open'), onPress: () => props.onOpenLook(props.responseRun!) }} /> : null}
        {crossingRefusal ? <PageNotice testID="number-check.crossing-refusal" tone="warning" iconName="warning-circle"
            title={(responseComputer?.on === false ? null : refusedStart?.failed?.title) ?? (onlySends && startResponse ? t('viewChecks.notSent') : formatTriggerDispositionTitle(crossingRefusal))}
            announce={refusedStart?.failed ? 'alert' : undefined}
            description={startResponse && responseComputer?.on === false ? sayStartOnceOn(responseComputer.name, onlySends) : refusedStart?.failed?.description
                // Its title says what was missing then, so the line says that the computer is back, or why a message wasn't sent.
                ?? (!startResponse || refusedStart?.failed ? undefined : responseComputer?.on && crossingRefusal.reasonCode === NO_COMPUTER_REASON
                    ? sayWithComputer(responseComputer.name ?? t('viewChecks.thisComputer'), machine => t('alwaysOnLookAfter.repair.backOnline', { machine }))
                    : onlySends ? formatTriggerDispositionTitle(crossingRefusal) : undefined)}
            action={startResponse && responseComputer?.on && !refusedStart?.failed?.gone ? { testID: 'number-check.start-response', label: t(onlySends ? 'common.send' : 'common.start'),
                loading: refusedStart?.failed === null, onPress: () => void startNow(crossingRefusal, startResponse) } : null} /> : null}
        {noLook ? <ItemGroup surface="none"><View style={styles.aligned}><SurfaceStateCard testID="number-check.no-look" kind="error" size="line" title={noLook} /></View></ItemGroup> : null}
        {props.keyPause ? <ItemGroup surface="none"><View style={styles.aligned}>{props.keyPause}</View></ItemGroup> : null}
        {paused || (stopped && (!readyToSaveAgain || !!props.keyPause)) ? <PageNotice testID={`number-check.${kind}`} tone="neutral" iconName={paused ? 'pause-circle' : 'stop-circle'}
            title={(paused ? pausedUntil : null) ?? word(metric)} description={props.keyPause ? undefined : t(paused ? 'viewChecks.pausedLine' : 'viewChecks.stoppedForGood')}
            action={goOn ? { testID: 'number-check.go-on', label: t(paused ? 'viewChecks.goOnNow' : `${n}.startAgain`), loading: rowActions.busy, onPress: () => goOn() } : null} /> : null}
        {past && saidAbove ? askWhy ? <ItemGroup surface="none"><View style={[styles.aligned, styles.next]}>{askWhy}</View></ItemGroup> : null : past && last ? <PageNotice testID="number-check.past" iconName="warning-circle" tone={kind === 'crossed_second_limit' ? 'danger' : 'warning'}
            title={sided && last.value.kind === 'available' ? sayPast(numberText(last.value.value), last, facts.unit, nowMs) : word(metric, last)}
            description={sided ? [t('viewChecks.messageWords', sided), look?.words, look?.own?.returned].filter(Boolean).join(look?.own ? '\n' : ' ') : metricCheckByline(row)}
            action={look ? { testID: 'number-check.look', display: 'default', label: metricCheckLookAction(look), onPress: () => props.onOpenLook(look.route) } : null}
            control={improve ?? askWhy} />
            : unread ? <PageNotice testID="number-check.unread" iconName="warning-circle" tone="warning" title={word(metric)} description={metricCheckByline(row)} /> : null}
        <ItemGroup surface="none" testID="number-check.recent"><View style={styles.bars}>
            <ServiceCheckBars cells={bars.map(cell)} slots={NUMBER_CHECK_LOOKS} size="full" label={t(`${m}.columnRecent`, { count: NUMBER_CHECK_LOOKS })} decorative={false} testID="number-check.bars" />
            <View style={styles.caption}>{meta(firstBar)}
                {meta(now.looking && now.words ? now.words : joinHappierFacts(lastBar, last ? t(`${m}.checkedAt`, { time: formatServiceCheckMoment(last.at, nowMs) }) : null) ?? '', 'number-check.state')}</View>
        </View></ItemGroup>
        <ItemGroup surface="none" testID="number-check.facts"><View style={styles.aligned} onLayout={event => setFactsWidth(Math.round(event.nativeEvent.layout.width))}>
            <FactStrip facts={strip} layout="columns" scale="headline" narrow={factsWidth !== null && factsWidth < strip.length * FACT_MIN_WIDTH_PX} />
        </View></ItemGroup>
        {looks.loaded && (facts.curve || happened || again || facts.sealed) ? <ItemGroup surface="none" title={title} action={facts.unit !== 'reading' ? meta(t('viewChecks.each', { unit: facts.unit })) : undefined} testID="number-check.numbers">
            <View style={styles.numbers}>
                {happened || again ? <Text testID="number-check.happened" variant="meta" style={styles.quiet}>{[happened, again].filter(Boolean).join(' ')}</Text> : null}
                {facts.sealed ? <Text testID="number-check.sealed" variant="meta" style={styles.quiet}>{t('viewChecks.sealedNumbers')}</Text> : null}
                {facts.curve ? <CheckLooksChart testID="number-check.chart" name={title} curve={facts.curve} told={facts.toldFrom} phone={phone} onPress={props.onOpenView ?? props.onOpenWorkflow} /> : null}
            </View>
        </ItemGroup> : null}
        {looks.loaded && daysKnown ? <ItemGroup surface="none" title={t('projects.deployments.services.lastDays')} testID="number-check.days"
            action={firstDay > 0 ? meta(t(`${m}.noChecksBefore`, { day: formatDay(days[firstDay]!.at) })) : undefined}>
            <View style={styles.bars}>
                <ServiceCheckBars size="tile" slots={DAYS} label={t('projects.deployments.services.lastDays')} decorative={false}
                    cells={days.map(({ at, bar }) => ({ key: String(at), tone: bar?.tone ?? 'unobserved', label: formatDay(at),
                        valueLabel: (bar?.observedAt == null ? undefined : wordAt.get(bar.observedAt)) ?? t('projects.deployments.healthNotChecked') }))} />
                <View style={styles.caption}>{meta(formatDay(days[0]!.at))}{meta(t(`${m}.today`))}</View>
            </View>
        </ItemGroup> : null}
        {readings.length > 0 ? <ItemGroup title={t('projects.deployments.services.recentResults')} description={t('projects.deployments.services.recentResultsBody')} testID="number-check.results">
            {[...readings].reverse().slice(0, shown).map((reading, index, page) => {
                const state = metricCheckState(metricCheckAtReading(metric, reading), reading);
                const crossing = readCrossingEnd(reading);
                // One row that opens keeps the numbers of all of them in one column.
                const pageTells = page.some(({ told }) => told);
                return <Item key={reading.at} testID={`number-check.result.${reading.at}`} {...(crossing === null ? { mode: 'info' as const, reservesChevron: pageTells } : { onPress: () => props.onOpenCrossing(crossing) })} wrapDetail subtitle={lookedAt(reading.at)} {...(index === page.length - 1 ? { showDivider: false } : {})}
                    title={<InlineStatus tone={state?.tone === 'warning' || state?.tone === 'danger' ? state.tone : 'secondary'} label={state?.label ?? serviceCheckStatusWord('up')} />}
                    detail={reading.value.kind === 'available' ? numberText(reading.value.value) : undefined} />;
            })}
            {readings.length > shown || !looks.complete ? <View key="older" style={styles.older}>
                <TextLinkButton testID="number-check.older" size="body" label={t('projects.deployments.pageOlder')} disabled={looks.reading} onPress={() => {
                    setShown(shown + RESULTS_MORE);
                    if (!looks.complete && shown + RESULTS_MORE > readings.length) void looks.read(shown + RESULTS_MORE);
                }} />
            </View> : null}
            {looks.failed && !seeking ? <SurfaceStateCard testID="number-check.older-failed" size="line" kind="error" title={t('viewChecks.loadFailed')} action={{ label: t('common.retry'), onPress: () => void looks.read(shown) }} /> : null}
        </ItemGroup> : null}
        {stopped && !readyToSaveAgain ? null : <>
        {props.record?.kind === 'window' && props.change ? <CheckTells {...props.change} record={props.record} name={props.viewTitle ?? title} unit={facts.unit} unitText={unitText}
            looker={props.looker} periods={facts.series.series.periods} /> : <ItemGroup title={t('viewChecks.tells')} testID="number-check.tells">
            <Item testID="number-check.limit" title={sided ? t('viewChecks.crosses', { side: sided.side }) : t('viewChecks.limit')} detail={limit ? numberText(limit.value) : t(`${n}.notHere`)} {...pressable} />
            {kept ? <Item testID="number-check.how-long" title={t('viewChecks.howLong')} detail={kept.howLong} {...pressable} /> : null}
            <Item testID="number-check.looks" title={t('viewChecks.looks')} detail={looksWhen ?? undefined} wrapDetail {...pressable} />
            {facts.unit !== 'reading' ? <Item testID="number-check.counted" title={t('viewChecks.counted')} detail={t('viewChecks.countedValue', { unit: facts.unit })} {...pressable} /> : null}
            {kept && kept.atLeast !== null ? <Item testID="number-check.at-least" title={t('viewChecks.atLeast')} detail={formatCheckNumber(kept.atLeast)} {...pressable} /> : null}
            {kept ? <Item testID="number-check.again" title={t('viewChecks.again')} detail={t('viewChecks.againValue', { worse: kept.worse })} wrapDetail {...pressable} /> : null}
            {kept?.noNumber ? <Item testID="number-check.no-number" title={t('viewChecks.noNumber')} detail={t('viewChecks.noNumberLine')} wrapDetail {...pressable} /> : null}
        </ItemGroup>}
        <ItemGroup surface="none" title={t('workflows.triggers.section.title')} description={t('workflows.triggers.section.healthCheckInfo')} testID="number-check.then"><View style={styles.then}>
            <Text variant="body" emphasis="semiBold" style={styles.thenTitle}>{t('viewChecks.then')}</Text>
            <View style={phone ? styles.stack : styles.beside}>
                {/* Opened at this very crossing, its message stands above. */}
                {opened && opened === sent ? null : sent && typeof sent.told === 'object' ? <CheckMessagePreview label={t('viewChecks.asOn', { date: sayReadOn(sent, facts.unit) })}
                        curve={sent.told.curve ? <CheckMessageCurve testID="number-check.message.curve" name={title} curve={sent.told.curve} /> : null}
                        title={sent.told.title} text={sent.told.body ? sayNoticeHours(sent.told.body, sent.told.curve) : null} />
                    : props.sealed || facts.sealed ? <CheckMessagePreview label={t('viewChecks.asExample')} curve={null} title={t('viewChecks.homeSealed')} text={null} />
                    : sided ? <CheckMessagePreview label={t('viewChecks.asExample')} curve={null}
                        title={kept?.title ?? t('viewChecks.defaultTitle', { name: title, ...sided })}
                        text={kept?.message ? checkMessageOf(kept.message, sided, '…') : t('viewChecks.messageWords', sided)} /> : null}
                <View style={phone ? styles.stackedFields : styles.fields}>
                    <CheckSendTo testID="number-check.to" options={places}
                        selected={sendTo} onChange={null} machineId={null} homeTells={metric.looker === 'home'} failure={null} />
                    {props.further && furtherNames.length > 0 ? <CheckComputerSends computer={props.further.computer} places={furtherNames.join(', ')} /> : null}
                    {follows?.homeOccurrence && !follows.holds ? null : meta(follows?.own ? props.sealed ? t('viewChecks.ownApart', { workflow: ownTitle }) : t('viewChecks.ownOrder', { workflow: ownTitle }) : t(!follows ? 'viewChecks.noAi' : follows.improves ? props.sealed ? 'viewChecks.improveOrderApart' : 'viewChecks.improveOrder'
                        : props.sealed ? 'viewChecks.lookOrderApart' : 'viewChecks.lookOrder'), 'number-check.follows')}
                </View>
            </View>
            <View style={styles.workflow}><TextLinkButton testID="number-check.workflow" size="body" icon="tree-structure" trailingIcon="caret-right" label={t('viewChecks.openWorkflow')} onPress={props.onOpenWorkflow} /></View>
        </View></ItemGroup>
        {props.others}
        {props.viewTitle || pause || goOn ? <ItemGroup title={t('viewChecks.settings')} testID="number-check.settings">
            {props.viewTitle ? <Item testID="number-check.view" title={t('viewChecks.looksAt')} subtitle={props.viewTitle} {...(props.onOpenView ? { onPress: props.onOpenView } : { mode: 'info' as const })} /> : null}
            {!stopped && (pause || goOn) ? <Item testID="number-check.paused-switch" title={t('viewChecks.paused')} showChevron={false} subtitle={paused ? pausedUntil ?? undefined : undefined}
                rightElement={<View ref={pausedRow}><Switch testID="number-check.paused-switch.control" value={paused} disabled={rowActions.busy} onValueChange={next => { if (next) pause?.(pausedRow); else goOn?.(); }} /></View>} /> : null}
        </ItemGroup> : null}
        </>}
    </ItemList></CorePluginUiPresentationScope>;
}

/** A notice as wide as the page's own column, where the bars and the numbers stand. Its buttons keep their own width on a phone. */
const PageNotice = ({ action, control, ...props }: Omit<React.ComponentProps<typeof AttentionBanner>, 'control'> & Readonly<{ control?: React.ReactNode }>) => <ItemGroup surface="none"><View style={stylesheet.aligned}>
    <AttentionBanner {...props} placement="inline" actionPlacement={action && control ? 'below' : undefined} control={action ? <>
        <RoundButton testID={action.testID} size="small" display={action.display ?? 'secondary'} title={action.label} loading={action.loading} onPress={action.onPress} />
        {control}
    </> : control} />
</View></ItemGroup>;

/**
 * "41 on Friday": a daily number has the day it was counted for, an hourly one the hour its number ended with, and any other the day it was read. A whole week is
 * "last week" until the next one is over, and an older one has the date it began.
 */
function sayPast(value: string, { at, period }: MetricCheckReading, unit: CheckUnit, nowMs: number): string {
    if (unit === 'week' && period) return t('viewChecks.pastWeek', { value, week: nowMs - period.to < 7 * DAY_MS ? null : formatCheckPeriod(period.from, true, 'since') });
    return t('viewChecks.pastOn', { value, day: unit === 'day' && period
        ? formatWithCachedDateTimeFormatter(period.from, undefined, { weekday: 'long', timeZone: 'UTC' }) : formatWithCachedDateTimeFormatter(unit === 'hour' && period ? readCheckPeriodMoment(period, false) : at, undefined,
            { weekday: 'long', ...(unit === 'hour' ? { hour: 'numeric', minute: '2-digit' } : {}) }) });
}

/** The day it was read; an hourly one has the hour its number ended with, as its message says. */
function sayReadOn(reading: MetricCheckReading, unit: CheckUnit): string {
    return unit === 'hour' ? formatWithCachedDateTimeFormatter(readCrossingEnd(reading) ?? reading.at, undefined, { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
        : formatDay(reading.at);
}

const sayStartOnceOn = (name: string | null, sends: boolean) => sayWithComputer(name ?? t('viewChecks.thisComputer'), computer => t(sends ? 'viewChecks.sendOnceOn' : 'viewChecks.startOnceOn', { computer }));

/** What a notice says instead once its button was refused: another reason is its title, the same one only says when it can start. */
type StartRefusal = Readonly<{ title?: string; description?: string; gone?: true }>;

/** Why the Home still couldn't start it. */
function describeStartRefusal(refusal: AutomationTriggerDispositionEntryV1, result: Exclude<Awaited<ReturnType<StartMetricCheckResponse>>, { kind: 'run' }>, computer: string | null, sends: boolean): StartRefusal {
    const reason = result.kind === 'blocked' ? result.reason : 'admission_unavailable';
    if (reason === refusal.reasonCode) return { description: sayStartOnceOn(computer, sends) };
    return { title: reason === 'concurrentRunLimitReached' ? formatTriggerDispositionTitle({ ...refusal, reasonCode: reason })
        : reason === 'hostedEventLimitReached' ? t(`${m}.homeCheck.alertMonthUsed`)
            : resolveWorkflowProblemPresentation(new WorkflowActionError({ message: reason, rawCode: reason })).message };
}

/** What the window knows of the check beyond its limit. */
function readRule(saved: ViewCheckRecord | null, unit: CheckUnit) {
    if (saved?.kind !== 'window') return null;
    const { care } = saved.value;
    const own = saved.looker === 'computer' ? saved.value : null;
    const waits = care.readings > 1 ? { count: care.readings, unit } : null;
    return { computer: own !== null, atLeast: care.atLeast, worse: care.secondLimit !== null, noNumber: own?.notifyOnMissingUpdates === true, sendTo: saved.looker === 'home' ? readHomeSendTo(saved.value.telegram) : saved.value.sendTo, title: own?.title ?? null, message: own?.message ?? null,
        howLong: waits ? t('viewChecks.inARow', waits) : t('viewChecks.atOnce'), row: waits ? t('viewChecks.rowWords', waits) : null };
}

/** "It looks again tomorrow at 08:00", or the day by name once that is further away. */
function looksNext(at: number, nowMs: number, first: boolean): string {
    const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
    const ahead = Math.round((midnight(at) - midnight(nowMs)) / DAY_MS);
    return t(first ? 'viewChecks.firstLookAt' : 'viewChecks.looksAgain', { day: ahead <= 0 ? null : t('workflows.triggers.row.nextDays', { count: ahead }),
        time: formatWithCachedDateTimeFormatter(at, undefined, { hour: 'numeric', minute: '2-digit' }) });
}

/** The page menu's glyph for each of a check's own actions. */
const ACTION_ICONS: Readonly<Record<string, IconName>> = { 'check-now': 'arrow-clockwise', pause: 'pause', resume: 'play', stop: 'stop' };

const stylesheet = StyleSheet.create(theme => ({
    actions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    aligned: { paddingHorizontal: PAGE_LIST_METRICS.headingOpticalInsetPx },
    bars: { gap: theme.space.s8, paddingHorizontal: PAGE_LIST_METRICS.headingOpticalInsetPx },
    older: { alignItems: 'flex-start', paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx, paddingTop: theme.space.s12 },
    caption: { flexDirection: 'row', justifyContent: 'space-between', gap: theme.space.s12 },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    numbers: { gap: theme.space.s16, paddingHorizontal: PAGE_LIST_METRICS.headingOpticalInsetPx },
    then: { gap: theme.space.s16, paddingHorizontal: PAGE_LIST_METRICS.headingOpticalInsetPx },
    next: { alignItems: 'flex-start' },
    workflow: { marginTop: theme.space.s8 },
    thenTitle: { marginTop: theme.space.s16 },
    beside: { flexDirection: 'row', gap: theme.space.s16 },
    stack: { gap: theme.space.s16 },
    stackedFields: { gap: theme.space.s12 },
    fields: { flex: 1, minWidth: 0, gap: theme.space.s12 },
}));
