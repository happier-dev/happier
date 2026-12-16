import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { StackedSeriesChart, type HappierPageOperation } from '@happier-dev/plugin-ui/presentation';
import { isMachineHealthCheckEventSourceV1, readHealthCheckEventSubjectV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { APP_CALLS_SPEND_EVIDENCE_LABEL } from '@happier-dev/plugin-sdk/usage';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { PluginEventAutomationEditor } from '@/components/automations/editor/PluginEventAutomationEditor';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import {
  InvestigationAgentActionButtons,
  type InvestigationAgentActionButtonModel,
} from '@/components/inbox/detail/InvestigationAgentActionButtons';
import { defaultInvestigateAction } from '@/components/inbox/detail/healthNoticeInvestigation';
import { InvestigationOutcomeBanner } from '@/components/inbox/detail/InvestigationOutcomeBanner';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { checkNowConfiguredHealthCheck } from '@/components/store/inventory/configuredHealthResults';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeaderMenu } from '@/components/ui/layout/PageHeaderEntityParts';
import { InlineStatus } from '@/components/ui/status/InlineStatus';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Switch } from '@/components/ui/forms/Switch';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SubjectTriggersSection } from '@/components/workflows/triggers/SubjectTriggersSection';
import { configuredHealthCheckAutomationSubject } from '@/components/store/inventory/configuredHealthResults';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type {
  HealthCheckMonitorPlacementEditSeed,
  PluginEventAutomationEditSeed,
} from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { removeWorkflowTrigger, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { Modal } from '@/modal';
import { presentActionExecutionFailure, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { HappyError } from '@/utils/errors/errors';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { sync } from '@/sync/sync';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { useInvestigateFailure } from '@/hooks/inbox/useInvestigateFailure';

import {
  readServiceCheckFacts,
  readServiceCheckRecent,
  readServiceCheckSettings,
  serviceCheckAutomationExecutionContext,
  serviceCheckShownDefinition,
  serviceCheckTitle,
  serviceCheckCauseText,
  serviceCheckKeyFlowCause,
  formatServiceCheckKeyFlowValue,
  formatServiceCheckShare,
  serviceCheckInvestigationSubject,
  serviceCheckSavedAutomationSubject,
  serviceCheckHistoryStrip,
  serviceCheckListFacts,
  serviceCheckRecentBars,
  serviceCheckAverageLatency,
  serviceCheckTodayUptime,
  serviceCheckUptimeText,
  serviceCheckStatusTone,
  serviceCheckStatusWord,
  serviceCheckStale,
  type ServiceCheckSettings,
  formatServiceCheckLatency,
  formatServiceCheckPeriod,
  formatServiceCheckUnit,
} from './serviceCheckPresentation';
import { ServiceCheckBars, type ServiceCheckBarCell } from './ServiceCheckBars';
import { ServiceCheckKeyFlowSection } from './ServiceCheckKeyFlowSection';
import { ServiceCheckPlacement } from './ServiceCheckPlacement';
import { useEnvironmentName } from './useEnvironmentName';
import { formatServiceCheckMoment } from './formatServiceCheckMoment';
import { useServiceCheckOfflineObservers } from './useServiceCheckOfflineObservers';
import { SERVICES_ROUTE } from './deploymentNavigation';
import { removeCheckFromSharedHealthSource } from './useDeploymentSavedChecks';

const k = 'projects.deployments.services' as const;
const m = 'projects.deployments.monitoring' as const;

const unit = formatServiceCheckUnit;
const formatLatency = formatServiceCheckLatency;
const formatSpan = (ms: number) => {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${unit(hours, 'hour')} ${unit(minutes % 60, 'minute')}` : unit(minutes, 'minute');
};
/** One page of retained results at a time; Older shows the next. */
const RESULTS_PAGE = 10;
/** The page's recent checks (MONITOR-LAB-1115 A3): its bars, the response chart and the average read the last 60. */
const PAGE_RESULTS = 60;
/** The narrowest column a fact reads in at title size on one line ("34 hr 22 min", "99.98%"). */
const FACT_MIN_WIDTH_PX = 128;
const percentText = (percent: number | null) => serviceCheckUptimeText(percent) ?? '—';
const formatDay = (ms: number) =>
  formatWithCachedDateTimeFormatter(ms, getPreferredLanguage(), { month: 'short', day: 'numeric', timeZone: 'UTC' });

type CheckSetting = 'address' | 'expect' | 'from' | 'alert' | 'failsWhen';

type SeedRead = Readonly<{
  key: string;
  seed: PluginEventAutomationEditSeed | null;
  placementSeed: HealthCheckMonitorPlacementEditSeed | null;
}>;

/**
 * Read the saved Check source and placement seed once through the automation edit-seed owner, keeping the last opened
 * settings during refresh. A read that settles without a source says so (`unavailable`) and can be read again; it never
 * reads as no settings.
 */
function useCheckSeed(row: ManagedConfiguredCheckRow) {
  const key = JSON.stringify([row.scope.serverId, row.scope.accountId, row.automationId, row.triggerId]);
  const revision = row.native.triggers.find(trigger => trigger.id === row.triggerId)?.revision;
  const [read, setRead] = React.useState<SeedRead | null>(null);
  const [generation, setGeneration] = React.useState(0);
  React.useEffect(() => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && lifetime?.isCurrent() === true;
    void sync
      .getHealthCheckEditAndPlacementSeed(row.automationId, row.triggerId, controller.signal)
      .then((result) => {
        if (current()) setRead({ key, seed: result?.editSeed ?? null, placementSeed: result?.placementSeed ?? null });
      })
      .catch(() => {
        if (current()) setRead({ key, seed: null, placementSeed: null });
      });
    return () => {
      controller.abort();
    };
  }, [generation, key, row.automationId, row.triggerId, revision]);
  const retry = React.useCallback(() => {
    setGeneration((value) => value + 1);
  }, []);
  const settled = read?.key === key ? read : null;
  return {
    seed: settled?.seed ?? null,
    placementSeed: settled?.placementSeed ?? null,
    unavailable: settled !== null && settled.seed === null,
    retry,
  };
}

/**
 * What a Check is, under its name (lab A3): its kind, how often and from which Machine, the list row's own facts.
 * The target is the name and its state stands in the banner and under the bars, so neither repeats here. A named Key
 * flow also says its routes, the service it checks and the Environment it runs in (lab p7Flows detail).
 */
export function useServiceCheckMeta(row: ManagedConfiguredCheckRow | null): string | null {
  const facts = row ? serviceCheckListFacts(row) : null;
  const observer = useServerScopedMachineLabel(row?.scope.serverId ?? null, facts?.observerMachineId ?? null);
  const head = row ? serviceCheckShownDefinition(row.definitionFacts, null) : null;
  const definition = head?.kind === 'available' ? head.definition : null;
  const keyFlow = definition?.keyFlow ?? null;
  const inventoryEnvironment = keyFlow && row?.definitionFacts.kind === 'available'
    ? row.definitionFacts.environmentNames?.get(keyFlow.environmentId)
    : undefined;
  const fallbackEnvironment = useEnvironmentName(row?.scope.serverId ?? null,
    inventoryEnvironment === undefined ? keyFlow?.environmentId ?? null : null).name;
  const environment = inventoryEnvironment ?? fallbackEnvironment;
  if (!row || !facts || row.definitionFacts.kind === 'loading') return null;
  const every = facts.every
    ? observer
      ? t(`${k}.checkEvery`, { period: facts.every, machine: observer })
      : t(`${k}.checkEveryAnywhere`, { period: facts.every })
    : null;
  const flow = keyFlow ? [
    definition?.targetLabel !== facts.title ? definition?.targetLabel ?? null : null,
    every,
    t(`${m}.keyFlowChecksService`, { service: keyFlow.serviceName }),
    environment,
  ] : [every];
  return [facts.kind, ...flow].filter(Boolean).join(' · ') || null;
}

/**
 * One Check's detail (pfc-redesign rdDet-chk), the same body in the details pane and as its page: who checks what
 * and how often, whether it is failing first, the last result, response and 30-day uptime, each target's latest result,
 * then its settings. Every fact is the owner's: configured health results (with UPTIME-HISTORY's 30 days) and the
 * saved source; settings open the Check's editor.
 */
export function ServiceCheckDetail(
  props: Readonly<{
    row: ManagedConfiguredCheckRow;
    nowMs?: number;
    checkId?: string;
    /** Its header (the page's, or the details pane's band) says what the Check is, under the name (lab A3). */
    metaInHeader?: boolean;
    /**
     * The Check page draws its header through this, with the check's actions at its end (lab A3: Check now and ⋯); the
     * pane keeps them at the top of the body under its own title.
     */
    renderHeader?: (actions: React.ReactNode) => React.ReactNode;
  }>,
) {
  const { row } = props;
  const { theme } = useUnistyles();
  const router = useRouter();
  const retained = readServiceCheckFacts(row.lastResults);
  const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  const { seed, placementSeed, unavailable: seedUnavailable, retry: retrySeed } = useCheckSeed(row);
  const setupSeed = React.useMemo(() => {
    if (!seed || !isMachineHealthCheckEventSourceV1({ eventRef: seed.eventRef, sourceContractVersion: seed.source.sourceContractVersion }) ||
      seed.eventRef.localId === HEALTH_CHECK_EVENT_REFS_V1.status.localId ||
      readHealthCheckEventSubjectV1(seed.source.sourceConfig) === null) return seed;
    // Saved failure and recovery Events can carry native check settings. The status Event owns their editor.
    return { ...seed, eventRef: HEALTH_CHECK_EVENT_REFS_V1.status };
  }, [seed]);
  const retainedCheckId = props.checkId ?? (retained.checks.find(
    (check) => serviceCheckStatusTone(check.result.status) !== null,
  ) ?? retained.checks[0])?.checkId ?? null;
  const settings = React.useMemo(() => readServiceCheckSettings(seed, retainedCheckId), [seed, retainedCheckId]);
  const checkNow = useCheckNow(settings?.run ?? null, settings?.observerMachineId ?? null, row.scope);
  const facts = checkNow.latest ? readServiceCheckFacts(row.lastResults, checkNow.latest) : retained;
  const shown = facts.checks.find((check) => check.checkId === (retainedCheckId ?? checkNow.latest?.checkId)) ?? null;
  const observedAt = shown?.result.observedAt
    ?? facts.checks.reduce<number | null>((latest, check) =>
      latest === null || check.result.observedAt > latest ? check.result.observedAt : latest, null);
  const mountNowRef = React.useRef<number | null>(null);
  const nowMs = props.nowMs ?? observedAt ?? (mountNowRef.current ??= Date.now());
  const shownCheckId = shown?.checkId ?? null;
  const selectedCheckId = props.checkId ?? shownCheckId;
  const serverIdForSubject = row.scope.serverId;
  const investigateSubject = React.useMemo(
    () => serviceCheckInvestigationSubject(seed, selectedCheckId, serverIdForSubject),
    [seed, selectedCheckId, serverIdForSubject],
  );
  const serverId = row.scope.serverId;
  // The retained health source owns this Check's identity; a saved Check with no result yet reads it from its saved
  // source, so its Automations are there before the first result.
  const automationSubject = React.useMemo(
    () => (shownCheckId ? configuredHealthCheckAutomationSubject(row.lastResults, shownCheckId, serverId) : null)
      ?? serviceCheckSavedAutomationSubject(seed, selectedCheckId, serverId),
    [row.lastResults, shownCheckId, selectedCheckId, serverId, seed],
  );
  const observer = useServerScopedMachineLabel(
    serverId,
    settings?.observerMachineId ?? null,
  );
  // The collector reads the saved window. The observer remains the owner of the persisted Check result.
  const collectorTrend = serviceCheckListFacts(row).collectorTrend;
  const collectorLabel = useServerScopedMachineLabel(serverId, collectorTrend?.collectorMachineId ?? null);
  const [pendingPaused, setPendingPaused] = React.useState<boolean | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const pausing = pendingPaused !== null;
  const enabled = pendingPaused === null ? row.native.enabled : !pendingPaused;
  const addressRowKey = `${row.automationId}\n${row.triggerId}`;
  const [addressEditState, setAddressEdit] = React.useState<Readonly<{
    rowKey: string;
    checkId: string;
    lifetime: ReturnType<typeof captureActiveServerAccountScopeLifetime>;
    field: CheckSetting;
    submission?: Readonly<{
      trigger: NonNullable<Parameters<typeof updateWorkflowTrigger>[0]['patch']['trigger']>;
      error?: ReturnType<typeof resolveWorkflowProblemPresentation>;
    }>;
  }> | null>(null);
  const addressEdit = addressEditState?.rowKey === addressRowKey ? addressEditState : null;
  const addressLifetime = addressEdit?.lifetime;
  const canEditAddress = Boolean(addressLifetime?.isCurrent() && areServerAccountScopesEqual(addressLifetime.scope, row.scope));
  const openEditor = (field: CheckSetting = 'address') => {
    if (addressEdit?.submission && !addressEdit.submission.error) return;
    const checkId = settings?.run.check.checkId ?? definition?.checkId;
    if (!checkId) return;
    setAddressEdit({ rowKey: addressRowKey, checkId, field, lifetime: captureActiveServerAccountScopeLifetime() });
  };
  const saveSource = (trigger: NonNullable<Parameters<typeof updateWorkflowTrigger>[0]['patch']['trigger']>) => {
    if (!seed || !addressEdit || !addressLifetime || !canEditAddress) return;
    const saving = { ...addressEdit, submission: { trigger } };
    setAddressEdit(saving);
    void updateWorkflowTrigger({ automationId: seed.automationId, triggerId: seed.triggerId,
      expectedRevision: row.native.templateVersion, patch: { trigger } }, { accountLifetime: addressLifetime })
      .then(() => {
        if (addressLifetime.isCurrent()) setAddressEdit(current => current === saving ? null : current);
      }, error => {
        if (addressLifetime.isCurrent()) setAddressEdit(current => current === saving
          ? { ...saving, submission: { trigger, error: resolveWorkflowProblemPresentation(error) } } : current);
      });
  };
  const finishAddressSetup: NonNullable<React.ComponentProps<typeof PluginEventAutomationEditor>['savedSourceSetup']>['onSettled'] = result => {
    if (result.kind === 'cancelled') { setAddressEdit(null); return; }
    if (!seed) return;
    const { enabled: _enabled, ...trigger } = result.trigger;
    saveSource({ ...trigger, eventRef: seed.eventRef });
  };
  const setPaused = async (paused: boolean) => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (pausing || deleting || savingAddress || !lifetime || !areServerAccountScopesEqual(lifetime.scope, row.scope)) return;
    setPendingPaused(paused);
    try {
      await updateWorkflowTrigger({
        automationId: row.automationId,
        expectedRevision: row.native.templateVersion,
        patch: { enabled: !paused },
      }, { accountLifetime: lifetime });
    } catch (error) {
      if (lifetime.isCurrent()) void Modal.alert(t('workflows.triggers.section.saveFailed'), resolveWorkflowProblemPresentation(error).message);
    } finally {
      setPendingPaused(null);
    }
  };
  const savingAddress = Boolean(addressEdit?.submission && !addressEdit.submission.error);
  const sharedCheckWatcher = row.native.observationOnly && seed?.observation.kind === 'checkpointedPull'
    ? seed.observation.watcherMaterializationRef : null;
  const deleteCheck = async () => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (deleting || pausing || savingAddress || !seed || !settings || !lifetime
      || !areServerAccountScopesEqual(lifetime.scope, row.scope)) return;
    setDeleting(true);
    try {
      if (settings.sourceCheckCount === 1) {
        // An observation-only Automation with no other trigger can be withdrawn as a whole.
        if (row.native.observationOnly && row.native.triggers.length === 1) {
          await removeWorkflowTrigger({ automationId: row.automationId }, { accountLifetime: lifetime });
        } else {
          // The Action prompts for removing a whole Automation. Deleting its Check needs its own UI confirmation.
          const confirmed = await Modal.confirm(t(`${k}.deleteCheck`), settings.address ?? settings.label,
            { confirmText: t('common.delete'), destructive: true });
          if (!confirmed) return;
          await removeWorkflowTrigger({ automationId: row.automationId, triggerId: seed.triggerId }, { accountLifetime: lifetime });
        }
      } else {
        if (!sharedCheckWatcher) return;
        const outcome = await removeCheckFromSharedHealthSource(lifetime, {
          automationId: row.automationId, triggerId: seed.triggerId, checkId: settings.run.check.checkId,
          machineId: sharedCheckWatcher.machineId,
        });
        if (outcome.status !== 'removed') return;
      }
      if (!lifetime.isCurrent()) return;
      publishHomeAccountChange(lifetime.scope.serverId, [row.automationId], { changeKinds: ['automation'] });
      router.replace(SERVICES_ROUTE);
    } catch (error) {
      if (lifetime.isCurrent() && !(error instanceof WorkflowActionError && (error.rawCode === 'approval_canceled' || error.approval))) {
        void Modal.alert(t(`${k}.deleteCheck`), resolveWorkflowProblemPresentation(error).message);
      }
    } finally {
      setDeleting(false);
    }
  };
  // The shared header menu, so a phone's bar folds its rows into the one "⋯" instead of nesting a second one.
  const menu = <PageHeaderMenu triggerTestID="services.check.menu" actions={[
    { id: 'edit', testID: 'services.check.menu.edit', title: t(`${k}.editCheck`), onSelect: () => openEditor() },
    { id: 'delete', testID: 'services.check.menu.delete', title: t(`${k}.deleteCheck`), destructive: true,
      disabled: !settings || deleting || pausing || savingAddress || (settings.sourceCheckCount > 1 && !sharedCheckWatcher),
      onSelect: () => void deleteCheck() },
  ]} />;
  const rowForPresence = React.useMemo(() => [row], [row]);
  // The pane says its Machine is offline at rest, not only once an editor opens (PAGE-ACCEPT-176 R10-D4).
  const offlineObservers = useServiceCheckOfflineObservers(rowForPresence, row.scope, true);
  const stale = serviceCheckStale(row, offlineObservers);
  const failing =
    enabled &&
    !stale &&
    serviceCheckStatusTone(facts.status) !== null;
  const statusText = enabled
    ? serviceCheckStatusWord(facts.status)
    : t(`${k}.paused`);
  // The target comes from the inventory's definition facts; the page never reads a target itself.
  const head = serviceCheckShownDefinition(row.definitionFacts, selectedCheckId);
  const definition = head.kind === 'available' ? head.definition : null;
  const meta = useServiceCheckMeta(props.metaInHeader ? null : row);
  const lastTone = shown ? serviceCheckStatusTone(shown.result.status) : null;
  const recent = shown ? readServiceCheckRecent(shown) : null;
  const shownKeyFlow = definition?.keyFlow ?? null;
  const spendBasis = shownKeyFlow?.measure.kind === 'spend'
    ? shown?.result.evidence?.items?.find(item => item.source.kind === 'alert'
      && item.source.label === APP_CALLS_SPEND_EVIDENCE_LABEL)?.text
    : undefined;
  const keyFlowCause = shownKeyFlow && shown ? serviceCheckKeyFlowCause(shownKeyFlow, shown.result) : null;
  const causeText = keyFlowCause ? keyFlowCause.text : serviceCheckCauseText(shown?.result.cause);
  const latencies = recent
    ? recent.results.slice(0, PAGE_RESULTS).flatMap((result) => (result.latencyMs === undefined ? [] : [result])).reverse()
    : [];
  const average = recent ? serviceCheckAverageLatency(recent, PAGE_RESULTS) : null;
  const today = shown?.history ? serviceCheckTodayUptime(shown.history, nowMs) : null;
  const heroBars = serviceCheckRecentBars(recent, PAGE_RESULTS);
  const heroCells = heroBars.bars.map((bar): ServiceCheckBarCell => ({
    key: bar.key, tone: bar.tone,
    label: bar.observedAt === null ? t('projects.deployments.healthNotChecked') : formatServiceCheckMoment(bar.observedAt),
    ...(bar.status ? { valueLabel: serviceCheckStatusWord(bar.status) } : {}),
  }));
  const heroKept = heroBars.bars.filter((bar) => bar.observedAt !== null).length;
  const [resultsShown, setResultsShown] = React.useState(RESULTS_PAGE);
  // The facts go two to a row where their columns would squeeze a value onto two lines (a details pane, a phone).
  const [factsWidth, setFactsWidth] = React.useState<number | null>(null);
  // Response, its average, today's and the 30-day uptime (lab A3); the state and when it was checked stand under the bars.
  const stripFacts: FactStripFact[] = [
    ...(!stale && recent?.failingSince !== null && recent?.failingSince !== undefined
      ? [
          {
            key: 'failingFor',
            label: t(`${k}.failingFor`),
            value: formatSpan(nowMs - recent.failingSince),
            tone: lastTone === 'danger' ? 'danger' as const : 'attention' as const,
            ...(recent.failureStreak !== null ? { detail: t(`${k}.failureStreak`, { count: recent.failureStreak }) } : {}),
          },
        ]
      : []),
    ...(shownKeyFlow ? keyFlowFacts(shownKeyFlow, shown?.result.measurements,
      shown?.result.status === 'unknown' ? causeText : null) : [
      {
        key: 'response',
        label: t(`${k}.response`),
        value: shown?.result.latencyMs === undefined || !shown ? '—' : formatLatency(shown.result.latencyMs),
        ...(shown?.result.latencyMs === undefined ? {} : { detail: t(`${m}.latest`) }),
      },
      {
        key: 'average',
        label: t(`${m}.average`),
        value: average ? formatLatency(average.averageMs) : '—',
        ...(average ? { detail: t(`${m}.averageDetail`, { count: average.count }) } : {}),
      },
    ]),
    {
      key: 'today',
      label: t(`${m}.uptimeToday`),
      value: percentText(today),
      detail: t(`${m}.uptimeTodayDetail`),
    },
    {
      key: 'uptime',
      label: t(`${m}.uptime`),
      value: percentText(facts.uptimePercent),
      detail: t(`${m}.uptimeDays`),
    },
  ];
  const keyFlow = definition?.keyFlow ?? settings?.keyFlow ?? null;
  const expect = settings?.expectStatus
    ? settings.keyword
      ? t(`${k}.expectStatusKeyword`, {
          status: String(settings.expectStatus),
          keyword: settings.keyword,
        })
      : t(`${k}.expectStatus`, { status: String(settings.expectStatus) })
    : null;
  const from = settings?.observerMachineId === null ? t(`${k}.checkFromWebhook`) : observer;
  const alert = settings ? [
    t(`${k}.alertFailures`, { count: settings.failuresBeforeAlert }),
    settings.alertChannels ? t(`${k}.alertChannels`, { count: settings.alertChannels }) : null,
  ].filter(Boolean).join(' · ') : null;
  const editField = addressEdit?.field;
  const settingInteraction = (field: CheckSetting, editable = true) => !editable || editField === field
    ? { mode: 'info' as const }
    : { onPress: () => openEditor(field) };
  const observerId = settings?.observerMachineId ?? (row.definitionFacts.kind === 'available' ? row.definitionFacts.observerMachineId : null);
  const offlineObserver = observerId !== null && offlineObservers.has(observerId) ? observerId : null;
  const showRecovery = (title: string, action: NonNullable<React.ComponentProps<typeof SurfaceStateCard>['action']>) => (
    <SurfaceStateCard testID="services.check.settings.recovery" size="line" kind="unavailable" title={title} action={action} />
  );
  const submitted = addressEdit?.submission;
  const checkEditor = addressEdit ? <View testID="services.check.settings.editor">
    {submitted?.error ? showRecovery(submitted.error.message, {
      label: t('common.retry'), onPress: () => saveSource(submitted.trigger),
    }) : submitted ? <SurfaceStateCard size="line" kind="loading" title={t(`${k}.checkSaving`)} />
      // Name the Machine and the way out, not the mechanism (PAGE-ACCEPT-176 R9-D3).
      : offlineObserver && editField !== 'from' ? showRecovery(t(`${k}.checkMachineOffline`, { machine: observer ?? t('approvals.machineNotKnown') }), {
        label: t('runs.openMachine'),
        onPress: () => router.push(machinePageHref({ door: 'rail', target: { machineId: offlineObserver, serverId } })),
      })
        : setupSeed && canEditAddress ? (
          <PluginEventAutomationEditor key={`${addressEdit.checkId}/${addressEdit.field}`}
            automationId={setupSeed.automationId} clientId={setupSeed.triggerId}
            seed={setupSeed} value={null} serverId={serverId}
            authoringMachineId={setupSeed.observation.kind === 'durablePush' ? null : setupSeed.observation.watcherMaterializationRef.machineId}
            savedSourceSetup={{
              input: { selectedCheckId: addressEdit.checkId },
              chooseWatcher: addressEdit.field === 'from' && setupSeed.observation.kind !== 'durablePush',
              onSettled: finishAddressSetup,
              // The check's own sheet, not the Event it watches ("Health status changed") (PAGE-ACCEPT-176 R11-D3).
              heading: { title: t(`${k}.editCheck`), originLabel: t(`${k}.checkFrom`) },
              // A wait names what it reads and where, never a bare spinner (saved Kuma/Gatus edits, live sweep #193).
              waitingTitle: machineName => t(`${k}.checkEditOpening`, { machine: machineName ?? observer ?? t('machine.unnamedMachine') }),
              renderUnavailable: (retry, machineName) => showRecovery(
                t(`${k}.checkEditUnavailableOnMachine`, { machine: machineName ?? t('machine.unnamedMachine') }),
                { label: t('common.retry'), onPress: retry }),
            }}
            onComplete={() => {}}
            onCancel={() => setAddressEdit(null)} />
        ) : seedUnavailable || !canEditAddress ? showRecovery(t('projects.deployments.services.checkEditSourceUnreachable'), {
          label: t('common.retry'), onPress: retrySeed,
        }) : <SurfaceStateCard size="line" kind="loading"
          title={t(`${k}.checkEditOpening`, { machine: observer ?? t('machine.unnamedMachine') })} />}
  </View> : null;

  return (
    <View testID={`services.check.${row.automationId}.${row.triggerId}`}>
      {props.renderHeader ? props.renderHeader(
        <View style={styles.headerActions}>
          {settings ? <CheckNowButton checkNow={checkNow} /> : null}
          {menu}
        </View>,
      ) : null}
      {offlineObserver && !addressEdit ? <ItemGroup surface="none" header="none">
        <SurfaceStateCard testID="services.check.offline" size="line" kind="unavailable"
          title={t(`${k}.checkMachineOffline`, { machine: observer ?? t('approvals.machineNotKnown') })}
          action={{ label: t('runs.openMachine'), onPress: () => router.push(machinePageHref({ door: 'rail',
            target: { machineId: offlineObserver, serverId } })) }} />
      </ItemGroup> : null}
      {/* The head holds the meta line (beside the pane's title) and the check's actions; on the page (whose header holds
          the actions) it holds only what Check now says while it waits and Investigate, else nothing, so the bars stand
          right under the header (lab A3). */}
      {(props.metaInHeader || meta === null)
        && (props.renderHeader ? checkNow.state.kind === 'idle' : !settings) && !(failing && investigateSubject) ? null : (
      <ItemGroup surface="none" testID="services.check.head">
        {props.metaInHeader || meta === null ? null : (
          <Text
            variant="meta"
            style={styles.metaText}
            testID="services.check.meta"
          >
            {meta}
          </Text>
        )}
        <View style={styles.actions}>
          {settings ? (
            <View style={styles.checkNow}>
              {props.renderHeader ? null : (
                <View style={styles.headerActions}>
                  <CheckNowButton checkNow={checkNow} />
                  {menu}
                </View>
              )}
              <CheckNowStatus checkNow={checkNow} />
            </View>
          ) : null}
          {failing && investigateSubject ? (
            <CheckInvestigate subject={investigateSubject} serverId={serverIdForSubject} />
          ) : null}
        </View>
      </ItemGroup>
      )}
      {failing ? (
        <AttentionBanner
          testID="services.check.failing"
          tone={serviceCheckStatusTone(facts.status) ?? 'warning'}
          // Down is a target that cannot answer; a check that answers and breaks its rule is failing (D33).
          title={t(facts.status === 'down' ? `${m}.checkDownTitle` : `${k}.checkFailingTitle`)}
          {...(causeText ? { description: causeText } : {})}
        />
      ) : null}
      {shown ? (
        <ItemGroup surface="none" testID="services.check.recent">
          <View style={styles.hero}>
            <ServiceCheckBars cells={heroCells} slots={PAGE_RESULTS} size="full" label={t(`${m}.columnRecent`, { count: PAGE_RESULTS })}
              partialLead={heroBars.partialLead} decorative={false} testID="services.check.recent.bars" />
            <View style={styles.caption}>
              <Text variant="meta" style={styles.captionText}>{heroKept > 0 ? t(`${m}.heroOldest`, { count: heroKept }) : ''}</Text>
              <Text variant="meta" style={styles.captionText}>
                {stale
                  ? t(`${m}.staleState`, { time: formatServiceCheckMoment(shown.result.observedAt, nowMs) })
                  : shown.result.status === 'unknown' && shown.result.cause?.disclosure
                    ? shown.result.cause.disclosure
                    : [statusText, t(`${m}.checkedAt`, { time: formatServiceCheckMoment(shown.result.observedAt) })].join(' · ')}
              </Text>
            </View>
          </View>
        </ItemGroup>
      ) : null}
      <ItemGroup surface="none" testID="services.check.facts">
        <View onLayout={(event) => setFactsWidth(Math.round(event.nativeEvent.layout.width))}>
          <FactStrip facts={stripFacts} layout="columns" scale="headline"
            narrow={factsWidth !== null && factsWidth < stripFacts.length * FACT_MIN_WIDTH_PX} />
        </View>
        {spendBasis ? <Text variant="meta" style={styles.captionText}>{spendBasis}</Text> : null}
      </ItemGroup>
      {collectorTrend ? (
        <ServiceCheckKeyFlowSection key={JSON.stringify([addressRowKey, selectedCheckId])}
          scope={row.scope} trend={collectorTrend} collectorLabel={collectorLabel} nowMs={nowMs}
          noTrafficInCheckWindow={keyFlowCause?.noTraffic === true}
          limitTone={failing && facts.status === 'down' ? 'error' : 'warning'} />
      ) : null}
      {latencies.length >= 2 && !keyFlow ? (
        <ItemGroup title={t(`${m}.responseTime`)} action={<Text variant="meta" style={styles.captionText}>
          {t(`${m}.responseSpan`, { count: latencies.length })}</Text>} surface="none" testID="services.check.response">
          <StackedSeriesChart
            theme={pluginTheme}
            label={t(`${m}.responseTime`)}
            series={[{
              id: 'latency',
              label: t(`${k}.response`),
              color: theme.colors.text.secondary,
              points: latencies.map((result) => ({ id: String(result.observedAt), x: result.observedAt, y: result.latencyMs ?? null,
                label: formatServiceCheckMoment(result.observedAt) })),
            }]}
            variant="line"
            size="full"
            showLegend={false}
            showReadout={false}
            {...(average ? { reference: { value: average.averageMs, label: t(`${m}.average`) } } : {})}
          />
        </ItemGroup>
      ) : null}
      {facts.checks.map((check) => {
        const strip = check.history ? serviceCheckHistoryStrip(check.history, nowMs) : null;
        if (!strip) return null;
        // The strip's left edge is its oldest day; a check younger than the window says when its checks began (lab A3).
        const firstObserved = strip.findIndex((day) => day.tone !== 'unobserved');
        const began = firstObserved > 0 ? t(`${m}.noChecksBefore`, { day: formatDay(strip[firstObserved]!.dayStartAt) }) : null;
        return (
          <ItemGroup key={check.checkId} title={t(`${k}.lastDays`)} surface="none" testID={`services.check.history.${check.checkId}`}
            {...(began ? { action: <Text variant="meta" style={styles.captionText}>{began}</Text> } : {})}>
            <View style={styles.hero}>
              <ServiceCheckBars
                size="tile"
                slots={strip.length}
                label={t(`${k}.lastDays`)}
                decorative={false}
                cells={strip.map((day): ServiceCheckBarCell => ({
                  key: String(day.dayStartAt),
                  tone: day.tone,
                  label: formatDay(day.dayStartAt),
                  valueLabel: day.uptimePercent === null ? t('projects.deployments.healthNotChecked') : `${day.uptimePercent}%`,
                }))}
              />
              <View style={styles.caption}>
                <Text variant="meta" style={styles.captionText}>{formatDay(strip[0]!.dayStartAt)}</Text>
                <Text variant="meta" style={styles.captionText}>{t(`${m}.today`)}</Text>
              </View>
            </View>
          </ItemGroup>
        );
      })}
      {recent ? (
        <ItemGroup
          // Results are records the person reads down: a flat list with its section title, no card (lab A3; owner 11-15).
          surface="none"
          title={t(`${k}.recentResults`)}
          description={t(recent.partial ? `${k}.recentResultsPartial` : `${k}.recentResultsBody`)}
          testID="services.check.results"
        >
          {recent.results.slice(0, resultsShown).map((result) => (
            <Item
              key={result.observedAt}
              testID={`services.check.result.${result.observedAt}`}
              // The result's word in its tone through the shared Status (as Checks list rows draw it; FIDELITY G6b).
              title={<InlineStatus tone={serviceCheckStatusTone(result.status) ?? 'secondary'} label={serviceCheckStatusWord(result.status)} />}
              // When, what it answered and from where on line 2; the response alone on the right, the same short value
              // on every row so a phone never switches one row to stacked facts (lab A3 recent results).
              subtitle={[
                formatServiceCheckMoment(result.observedAt),
                result.cause?.httpStatus === undefined ? null : String(result.cause.httpStatus),
                // A measured check (a Key flow) says its error share beside its time (lab p7Flows detail).
                result.measurements?.errorRate === undefined ? null
                  : t(`${m}.keyFlowErrorShare`, { percent: formatServiceCheckShare(result.measurements.errorRate) }),
                observer ? t(`${k}.resultFrom`, { machine: observer }) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
              detail={result.latencyMs === undefined ? undefined : formatLatency(result.latencyMs)}
              mode="info"
            />
          ))}
        </ItemGroup>
      ) : null}
      {recent && recent.results.length > resultsShown ? (
        <ItemGroup surface="none" header="none">
          <SectionActionButton
            testID="services.check.results.older"
            title={t('projects.deployments.pageOlder')}
            icon="caret-right"
            onPress={() => setResultsShown((count) => count + RESULTS_PAGE)}
          />
        </ItemGroup>
      ) : null}
      {automationSubject ? (
        <SubjectTriggersSection
          subject={automationSubject}
          subjectName={serviceCheckTitle(definition,
            row.definitionFacts.kind === 'available' ? row.definitionFacts.environmentNames : undefined).title}
          executionContext={serviceCheckAutomationExecutionContext(settings)}
        />
      ) : null}
      <ItemGroup
        title={t('projects.deployments.tabSettings')}
        testID="services.check.settings"
      >
        {definition?.targetLabel ? (
          <Item
            testID="services.check.settings.address"
            title={keyFlow ? t(`${m}.keyFlowRoutes`) : t(`${k}.address`)}
            subtitle={
              <Text variant="meta" style={styles.mono}>
                {definition.targetLabel}
              </Text>
            }
            {...settingInteraction('address', definition.domainId === null || Boolean(keyFlow))}
          />
        ) : null}
        {editField === 'address' ? checkEditor : null}
        {keyFlow ? (
          <Item
            testID="services.check.settings.failsWhen"
            title={t(`${m}.keyFlowFailsWhen`)}
            subtitle={keyFlowRuleText(keyFlow)}
            {...settingInteraction('failsWhen')}
          />
        ) : null}
        {editField === 'failsWhen' ? checkEditor : null}
        {expect ? (
          <Item
            testID="services.check.settings.expect"
            title={t(`${k}.expect`)}
            subtitle={expect}
            {...settingInteraction('expect')}
          />
        ) : null}
        {editField === 'expect' ? checkEditor : null}
        {/* Check from: a Machine (this row) or Always-On on the Home, where the Home offers it. */}
        <ServiceCheckPlacement row={row} placementSeed={placementSeed} onPlacementChanged={retrySeed} machineDetail={settings ? (
          <Item
            testID="services.check.settings.from"
            title={t(`${k}.checkFrom`)}
            subtitle={from ?? undefined}
            {...settingInteraction('from')}
          />
        ) : null} />
        {editField === 'from' ? checkEditor : null}
        {settings ? (
          <Item
            testID="services.check.settings.alert"
            title={t(`${k}.alertAfter`)}
            subtitle={alert ?? undefined}
            {...settingInteraction('alert')}
          />
        ) : null}
        {editField === 'alert' ? checkEditor : null}
        <Item
          testID="services.check.settings.paused"
          title={t(`${k}.paused`)}
          rightElement={
            <Switch
              testID="services.check.settings.paused.switch"
              value={!enabled}
              disabled={pausing || deleting || savingAddress}
              onValueChange={(value) => void setPaused(value)}
            />
          }
        />
      </ItemGroup>
    </View>
  );
}

/**
 * A Key flow's latest measurement beside its limit, then its latest error share (lab p7Flows detail): both from the
 * persisted result's measurements. Unknown keeps the slot with an em dash and says why, never a zero.
 */
function keyFlowFacts(
  config: NonNullable<ServiceCheckSettings['keyFlow']>,
  measured: Readonly<{ value?: number; errorRate?: number }> | undefined,
  unknownCause: string | null,
): FactStripFact[] {
  const errorsMeasured = config.measure.kind === 'route' && config.measure.statistic === 'errorRate';
  const limit = formatServiceCheckKeyFlowValue(config, config.threshold.value);
  const latest = measured?.value === undefined ? null : formatServiceCheckKeyFlowValue(config, measured.value);
  const facts: FactStripFact[] = [{
    key: 'response',
    label: config.measure.kind === 'route' ? (errorsMeasured ? t(`${m}.keyFlowErrors`) : config.measure.statistic)
      : config.measure.kind === 'runtime' ? config.measure.metricName : t(`${m}.keyFlowSpend`),
    value: latest ?? '—',
    detail: unknownCause ?? (latest === null ? undefined : t(`${m}.keyFlowLatestLimit`, { limit })),
  }];
  if (config.measure.kind === 'route' && !errorsMeasured) {
    facts.push({ key: 'errors', label: t(`${m}.keyFlowErrors`),
      value: measured?.errorRate === undefined ? '—' : formatServiceCheckShare(measured.errorRate),
      detail: measured?.errorRate === undefined ? undefined : t(`${m}.latest`) });
  }
  return facts;
}

/** A Key flow's saved rule in words: "p95 above 800 ms, over 10 min". */
function keyFlowRuleText(config: NonNullable<ServiceCheckSettings['keyFlow']>): string {
  const measure = config.measure;
  const errors = measure.kind === 'route' && measure.statistic === 'errorRate';
  const value = formatServiceCheckKeyFlowValue(config, config.threshold.value);
  return t(`${m}.keyFlowRule`, {
    measure: measure.kind === 'route' ? (errors ? t(`${m}.keyFlowErrors`) : measure.statistic)
      : measure.kind === 'runtime' ? measure.metricName : t(`${m}.keyFlowSpend`),
    operator: t(config.threshold.operator === 'above' ? `${m}.keyFlowAbove` : `${m}.keyFlowBelow`),
    value,
    window: formatServiceCheckPeriod(config.windowMs),
  });
}

/** Check now runs the saved kind's public Action through the ordinary front door (policy, approval, Machine). */
type CheckNowState = Readonly<{ kind: 'idle' | 'running' }> | Readonly<{ kind: 'failed'; error: unknown }>;
type CheckNowResult = Awaited<ReturnType<typeof checkNowConfiguredHealthCheck>>;
type CheckNowControl = Readonly<{
  state: CheckNowState;
  latest: Readonly<{ checkId: string; result: CheckNowResult }> | null;
  run: () => void;
  cancel: () => void;
}>;

/** One Check now per page: the button (header or body) and what it says while it waits share this state. */
function useCheckNow(run: ServiceCheckSettings['run'] | null, observerMachineId: string | null,
  scope: ManagedConfiguredCheckRow['scope']): CheckNowControl {
  const [state, setState] = React.useState<CheckNowState>({ kind: 'idle' });
  const [settled, setSettled] = React.useState<Readonly<{
    run: ServiceCheckSettings['run'];
    scope: ManagedConfiguredCheckRow['scope'];
    result: CheckNowResult;
  }> | null>(null);
  const latest = run && settled?.run === run && areServerAccountScopesEqual(settled.scope, scope)
    ? { checkId: run.check.checkId, result: settled.result } : null;
  const controller = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => controller.current?.abort(), []);
  const start = React.useCallback(async () => {
    if (!run) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setState({ kind: 'running' });
    try {
      const result = await checkNowConfiguredHealthCheck({
        subject: run.subject,
        check: run.check,
        observerMachineId,
        signal: current.signal,
        serverId: scope.serverId,
        expectedAccountId: scope.accountId,
      });
      if (!current.signal.aborted) {
        setSettled({ run, scope, result });
        setState({ kind: 'idle' });
      }
    } catch (error) {
      if (!current.signal.aborted) setState({ kind: 'failed', error });
    }
  }, [run, observerMachineId, scope]);
  // The person can stop waiting: the Action's own signal is aborted; a result its Machine still sends arrives as usual.
  const cancel = React.useCallback(() => {
    controller.current?.abort();
    setState({ kind: 'idle' });
  }, []);
  return { state, latest, run: () => void start(), cancel };
}

function CheckNowButton(props: Readonly<{ checkNow: CheckNowControl }>) {
  return (
    <RoundButton
      testID="services.check.checkNow"
      display="secondary"
      title={t(`${k}.checkNow`)}
      loading={props.checkNow.state.kind === 'running'}
      onPress={props.checkNow.run}
    />
  );
}

/** Folded into a phone bar's "⋯", the button is the row that says "Check now" and runs it. */
CheckNowButton.happierPageOperation = ({ checkNow }: Parameters<typeof CheckNowButton>[0]): HappierPageOperation => ({
  id: 'services.check.checkNow',
  testID: 'services.check.checkNow',
  title: t(`${k}.checkNow`),
  pending: checkNow.state.kind === 'running',
  onPress: checkNow.run,
});

function CheckNowStatus(props: Readonly<{ checkNow: CheckNowControl }>) {
  const { state, cancel } = props.checkNow;
  // While it waits it says so, and after a few seconds how long (the loading state's own "Still waiting" clock).
  if (state.kind === 'running') {
    return (
      <SurfaceStateCard testID="services.check.checkNow.pending" kind="loading" size="line"
        title={t(`${k}.checkNowRunning`)}
        action={{ label: t('common.cancel'), onPress: cancel, testID: 'services.check.checkNow.cancel' }} />
    );
  }
  if (state.kind !== 'failed') return null;
  const error = state.error;
  if (error instanceof HappyError && error.code && error.failureCause) {
    const presentation = presentActionExecutionFailure({
      ok: false, errorCode: error.code, error: error.message, details: error.details,
      failureCause: error.failureCause, requestId: error.requestId, effectAttempted: error.effectAttempted,
    });
    return (
      <SurfaceStateCard testID="services.check.checkNow.failed" kind="error" size="line" title={presentation.reason}
        diagnosticCode={error.code}
        diagnosticDetail={presentation.technicalDetails.filter(line => line.key !== 'code')
          .map(line => `${line.label} ${line.value}`).join('\n')} />
    );
  }
  return (
    <Text variant="meta" style={styles.metaText} testID="services.check.checkNow.failed">
      {resolveActionExecutionErrorMessage(error, t('common.requestFailed'))}
    </Text>
  );
}

// A failing Check is a failure page like a receipt, an Inbox notice or a run: the task default (investigate) leads,
// then the subject's own records. 'subjectOnly' is the Environment page's mode, whose records set things up.
const CHECK_AGENT_ACTIONS = { agentActions: 'withDefault' } as const;

/** Investigate a failing Check through the one failure-investigation owner, on the subject its source watches. */
function CheckInvestigate(props: Readonly<{ subject: NonNullable<ReturnType<typeof serviceCheckInvestigationSubject>>; serverId: string }>) {
  const investigation = useInvestigateFailure(props.subject, CHECK_AGENT_ACTIONS);
  // Until the catalog answers, the one Investigate the failure pages show (MachineServicePage's fallback).
  const fallback = React.useMemo((): readonly InvestigationAgentActionButtonModel[] => [defaultInvestigateAction()], []);
  const actions = investigation.actions ?? fallback;
  return (
    <View style={styles.investigate} testID="services.check.investigate">
      <InvestigationAgentActionButtons
        actions={actions}
        pending={investigation.pending}
        compact={false}
        onLaunch={(mode, actionId) => {
          void investigation.launch(mode, actionId);
        }}
      />
      {investigation.showOutcome && investigation.outcome ? (
        <InvestigationOutcomeBanner
          outcome={investigation.outcome}
          serverId={props.serverId}
          testID="services.check.investigate.outcome"
          onChoosePlacement={investigation.investigateWithPlacement}
          pending={investigation.pending}
          placement="inline"
        />
      ) : null}
    </View>
  );
}


const styles = StyleSheet.create((theme) => ({
  metaText: { color: theme.colors.text.secondary },
  // The button keeps its own width; the waiting line under it takes the room it needs.
  checkNow: { gap: theme.space.s4, alignItems: 'flex-start' },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  investigate: { gap: theme.space.s8, alignItems: 'flex-start' },
  actions: { paddingTop: theme.space.s12, flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, alignItems: 'flex-start' },
  hero: { gap: theme.space.s8 },
  caption: { flexDirection: 'row', justifyContent: 'space-between', gap: theme.space.s12 },
  captionText: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
  mono: { ...Typography.mono(), color: theme.colors.text.secondary },
}));
