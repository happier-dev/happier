import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { HappierPageOperation } from '@happier-dev/plugin-ui/presentation';
import { isMachineHealthCheckEventSourceV1, readHealthCheckEventSubjectV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { APP_CALLS_SPEND_EVIDENCE_LABEL } from '@happier-dev/plugin-sdk/usage';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';

import { SavedHealthWatcherPinRecovery, useSavedHealthWatcherPin } from './SavedHealthWatcherPinRecovery';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { resolveTriggerEditorHref } from '@/components/workflows/triggers/triggerEditorDestination';
import { useActiveHomeAlwaysOnOffer } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { useMachinePreset } from '@/components/settings/machines/managed/useMachinePresets';
import { useWorkflowReferenceTitles } from '@/components/workflows/presentation/workflowReferenceOptions';
import { describeTriggerTarget } from '@/components/workflows/triggers/sessionTriggerGroups';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { PluginEventAutomationEditor } from '@/components/automations/editor/PluginEventAutomationEditor';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import {
  InvestigationAgentActionButtons,
  type InvestigationAgentActionButtonModel,
} from '@/components/inbox/detail/InvestigationAgentActionButtons';
import { defaultInvestigateAction } from '@/components/inbox/detail/healthNoticeInvestigation';
import { InvestigationOutcomeBanner } from '@/components/inbox/detail/InvestigationOutcomeBanner';
import { checkNowConfiguredHealthCheck } from '@/components/store/inventory/configuredHealthResults';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeaderMenu } from '@/components/ui/layout/PageHeaderEntityParts';
import { Switch } from '@/components/ui/forms/Switch';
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
import { t } from '@/text';
import { useInvestigateFailure } from '@/hooks/inbox/useInvestigateFailure';

import {
  readServiceCheckFacts,
  readServiceCheckSettings,
  serviceCheckAutomationExecutionContext,
  serviceCheckShownDefinition,
  serviceCheckTitle,
  serviceCheckCauseText,
  serviceCheckKeyFlowCause,
  formatServiceCheckKeyFlowValue,
  serviceCheckInvestigationSubject,
  serviceCheckSavedAutomationSubject,
  serviceCheckListFacts,
  serviceCheckStatusTone,
  serviceCheckStale,
  type ServiceCheckSettings,
  formatServiceCheckPeriod,
} from './serviceCheckPresentation';
import { ServiceCheckObservations } from './ServiceCheckObservations';
import { ServiceCheckKeyFlowSection } from './ServiceCheckKeyFlowSection';
import { ServiceCheckPlacement } from './ServiceCheckPlacement';
import { canEditHomeCheck, showHomeCheckEditSheet } from './HomeCheckEditSheet';
import { HomeHeartbeatAddress } from './HomeHeartbeatAddress';
import { useEnvironmentName } from './useEnvironmentName';
import { useServiceCheckOfflineObservers } from './useServiceCheckOfflineObservers';
import { SERVICES_ROUTE } from './deploymentNavigation';
import { removeCheckFromSharedHealthSource } from './useDeploymentSavedChecks';

const k = 'projects.deployments.services' as const;
const m = 'projects.deployments.monitoring' as const;

/** The check the Home runs by itself, when this is one. */
function homeCheckOf(row: ManagedConfiguredCheckRow | null) {
  return row?.definitionFacts.kind === 'available' ? row.definitionFacts.home ?? null : null;
}

function useCheckHomeName(row: ManagedConfiguredCheckRow | null): string | null {
  const offer = useActiveHomeAlwaysOnOffer(row && homeCheckOf(row) ? row.scope.serverId : null);
  return offer.kind !== 'unavailable' ? offer.homeName : null;
}

/** What a failure starts and where it runs, as the Workflow's own trigger says it. */
function HomeCheckWhenFailsRow({ row }: Readonly<{ row: ManagedConfiguredCheckRow }>) {
  const router = useRouter();
  const { serverId } = row.scope;
  const { automationId } = row;
  const { workflowDefinitionId } = row.native;
  const { sets } = useWorkflowTriggerSets(React.useMemo(() => workflowDefinitionId ? { workflow: workflowDefinitionId }
    : { scope: 'account_inline' as const, automationIds: [automationId] }, [workflowDefinitionId, automationId]));
  const set = sets.find(candidate => candidate.automationId === row.automationId);
  const target = set?.health === 'available' ? set.target : undefined;
  const title = useWorkflowReferenceTitles(React.useMemo(() => target?.kind === 'workflow' ? [target.ref] : [], [target]));
  const placement = set?.project?.sessionPlacement;
  const preset = useMachinePreset(placement?.kind === 'preset' ? serverId : '', placement?.kind === 'preset' ? placement.presetId : '');
  const machine = useServerScopedMachineLabel(serverId, set?.project?.machineId ?? null);
  const place = placement?.kind === 'preset' ? preset.state.value?.name : machine;
  return (
    <Item
      testID="services.check.settings.whenFails"
      title={t(`${m}.homeCheck.whenFails`)}
      subtitle={set ? [describeTriggerTarget(target, title), place].filter(Boolean).join(' · ') : t('common.loading')}
      onPress={() => router.push(resolveTriggerEditorHref({ serverId, automationId: row.automationId, triggerId: row.triggerId }) as never)}
    />
  );
}

/** Why the Home could not start what a failure starts, from the Automation owner's own reason. */
function alertNotStartedText(reason: string | undefined): string {
  const why = reason === undefined ? null
    : reason === 'noEnabledAssignment' || reason === 'machineRequired' ? t(`${m}.homeCheck.alertNoMachine`)
      : reason === 'concurrentRunLimitReached' ? t(`${m}.homeCheck.alertTooManyRuns`)
        : reason === 'hostedEventLimitReached' ? t(`${m}.homeCheck.alertMonthUsed`)
          : resolveWorkflowProblemPresentation(new WorkflowActionError({ message: reason, rawCode: reason })).message;
  return [`${t(`${m}.homeCheck.alertNotStarted`)}.`, why, t(`${m}.homeCheck.alertRetries`)].filter(Boolean).join(' ');
}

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
  const homeName = useCheckHomeName(row);
  const from = observer ?? homeName;
  if (!row || !facts || row.definitionFacts.kind === 'loading') return null;
  const every = facts.every
    ? from
      ? t(`${k}.checkEvery`, { period: facts.every, machine: from })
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
  const router = useRouter();
  const home = homeCheckOf(row);
  const homeName = useCheckHomeName(row);
  const retained = readServiceCheckFacts(row.lastResults);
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
  const nowMs = props.nowMs ?? Date.now();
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
    if (home) {
      const lifetime = captureActiveServerAccountScopeLifetime();
      if (lifetime && areServerAccountScopesEqual(lifetime.scope, row.scope)) showHomeCheckEditSheet({ lifetime, seed: home });
      return;
    }
    if (addressEdit?.submission && !addressEdit.submission.error) return;
    const checkId = settings?.run.check.checkId ?? definition?.checkId;
    if (!checkId) return;
    setAddressEdit({ rowKey: addressRowKey, checkId, field, lifetime: captureActiveServerAccountScopeLifetime() });
  };
  const detailLifetime = captureActiveServerAccountScopeLifetime();
  const pin = useSavedHealthWatcherPin(detailLifetime && areServerAccountScopesEqual(detailLifetime.scope, row.scope)
    ? { lifetime: detailLifetime, triggerId: row.triggerId } : undefined);
  const saveSource = (trigger: NonNullable<Parameters<typeof updateWorkflowTrigger>[0]['patch']['trigger']>) => {
    if (!seed || !addressEdit || !addressLifetime || !canEditAddress) return;
    const saving = { ...addressEdit, submission: { trigger } };
    setAddressEdit(saving);
    void updateWorkflowTrigger({ automationId: seed.automationId, triggerId: seed.triggerId,
      expectedRevision: row.native.templateVersion, patch: { trigger } }, { accountLifetime: addressLifetime })
      .then(receipt => pin.publish({ lifetime: addressLifetime, source: { receipt, triggerId: seed.triggerId },
        onPublished: () => setAddressEdit(current => current === saving ? null : current) }), error => {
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
    const saved = home ? { triggerId: home.triggerId, name: definition?.targetLabel ?? row.native.name } : seed && settings
      ? { triggerId: seed.triggerId, name: settings.address ?? settings.label } : null;
    if (deleting || pausing || savingAddress || !saved || !lifetime
      || !areServerAccountScopesEqual(lifetime.scope, row.scope)) return;
    setDeleting(true);
    try {
      if (home || settings?.sourceCheckCount === 1) {
        // The computer's source that waited for this check goes with it, unless it holds more.
        const source = placementSeed?.placement === 'home' ? placementSeed.machineSource : undefined;
        const waiting = source?.cameFrom && !source.enabled && source.config.checks.length <= 1 && !source.config.alerts ? source.triggerId : null;
        // An observation-only Automation with no other trigger can be withdrawn as a whole.
        if (row.native.observationOnly && row.native.triggers.every(trigger => trigger.id === saved.triggerId || trigger.id === waiting)) {
          await removeWorkflowTrigger({ automationId: row.automationId }, { accountLifetime: lifetime });
        } else {
          // The Action prompts for removing a whole Automation. Deleting its Check needs its own UI confirmation.
          const confirmed = await Modal.confirm(t(`${k}.deleteCheck`), saved.name,
            { confirmText: t('common.delete'), destructive: true });
          if (!confirmed) return;
          for (const triggerId of waiting === null ? [saved.triggerId] : [waiting, saved.triggerId]) {
            await removeWorkflowTrigger({ automationId: row.automationId, triggerId }, { accountLifetime: lifetime });
          }
        }
      } else {
        if (!sharedCheckWatcher || !settings) return;
        const outcome = await removeCheckFromSharedHealthSource(lifetime, {
          automationId: row.automationId, triggerId: saved.triggerId, checkId: settings.run.check.checkId,
          machineId: sharedCheckWatcher.machineId,
        });
        if (outcome.status !== 'removed') return;
      }
      if (!lifetime.isCurrent()) return;
      publishHomeAccountChange(lifetime.scope.serverId, [row.automationId], { changeKinds: ['automation'] });
      // Deployments lists what machines watch; a check the Home runs is listed on Monitoring.
      router.replace(home ? '/monitoring' : SERVICES_ROUTE);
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
    ...(home && !canEditHomeCheck(home) ? [] : [
      { id: 'edit', testID: 'services.check.menu.edit', title: t(`${k}.editCheck`), onSelect: () => openEditor() }]),
    { id: 'delete', testID: 'services.check.menu.delete', title: t(`${k}.deleteCheck`), destructive: true,
      disabled: deleting || pausing || savingAddress || !(home || settings)
        || ((settings?.sourceCheckCount ?? 1) > 1 && !sharedCheckWatcher),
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
  // The target comes from the inventory's definition facts; the page never reads a target itself.
  const head = serviceCheckShownDefinition(row.definitionFacts, selectedCheckId);
  const definition = head.kind === 'available' ? head.definition : null;
  const meta = useServiceCheckMeta(props.metaInHeader ? null : row);
  const shownKeyFlow = definition?.keyFlow ?? null;
  const spendBasis = shownKeyFlow?.measure.kind === 'spend'
    ? shown?.result.evidence?.items?.find(item => item.source.kind === 'alert'
      && item.source.label === APP_CALLS_SPEND_EVIDENCE_LABEL)?.text
    : undefined;
  const keyFlowCause = shownKeyFlow && shown ? serviceCheckKeyFlowCause(shownKeyFlow, shown.result) : null;
  const causeText = keyFlowCause ? keyFlowCause.text : serviceCheckCauseText(shown?.result.cause);
  const keyFlow = definition?.keyFlow ?? settings?.keyFlow ?? null;
  const expectStatus = settings?.expectStatus ?? (home && 'expectStatus' in home.definition.target ? home.definition.target.expectStatus : null);
  const expect = expectStatus
    ? settings?.keyword
      ? t(`${k}.expectStatusKeyword`, {
          status: String(expectStatus),
          keyword: settings.keyword,
        })
      : t(`${k}.expectStatus`, { status: String(expectStatus) })
    : null;
  const from = settings?.observerMachineId === null ? t(`${k}.checkFromWebhook`) : observer;
  // The Home looks twice before it calls a failure one.
  const failuresBeforeAlert = settings?.failuresBeforeAlert
    ?? (home ? Math.max(home.definition.kind === 'heartbeat' ? 1 : 2, home.definition.consecutiveFailuresBeforeAlerting) : null);
  const alert = failuresBeforeAlert !== null ? [
    t(`${k}.alertFailures`, { count: failuresBeforeAlert }),
    settings?.alertChannels ? t(`${k}.alertChannels`, { count: settings.alertChannels }) : null,
  ].filter(Boolean).join(' · ') : null;
  const editField = addressEdit?.field;
  const settingInteraction = (field: CheckSetting, editable = true) => !editable || editField === field || (home && !canEditHomeCheck(home))
    ? { mode: 'info' as const }
    : { onPress: () => openEditor(field) };
  const observerId = settings?.observerMachineId ?? (row.definitionFacts.kind === 'available' ? row.definitionFacts.observerMachineId : null);
  const offlineObserver = observerId !== null && offlineObservers.has(observerId) ? observerId : null;
  const showRecovery = (title: string, action: NonNullable<React.ComponentProps<typeof SurfaceStateCard>['action']>) => (
    <SurfaceStateCard testID="services.check.settings.recovery" size="line" kind="unavailable" title={title} action={action} />
  );
  const submitted = addressEdit?.submission;
  const checkEditor = addressEdit ? <View testID="services.check.settings.editor">
    {pin.recoveryProps ? <SavedHealthWatcherPinRecovery testID="services.check.settings.pin-recovery" {...pin.recoveryProps} />
      : submitted?.error ? showRecovery(submitted.error.message, {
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
      {pin.recoveryProps && !addressEdit ? <SavedHealthWatcherPinRecovery
        testID="services.check.pin-recovery" {...pin.recoveryProps} /> : null}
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
      <ServiceCheckObservations facts={facts} shown={shown} keyFlow={shownKeyFlow} enabled={enabled} stale={stale}
        causeText={home?.state.waitingAlert ? alertNotStartedText(home.state.waitingAlert.reason) : causeText}
        observerName={observer ?? homeName} latestOnly={home !== null} nowMs={nowMs}
        {...(spendBasis ? { factsNote: spendBasis } : {})}
        trend={collectorTrend ? (
        <ServiceCheckKeyFlowSection key={JSON.stringify([addressRowKey, selectedCheckId])}
          scope={row.scope} trend={collectorTrend} collectorLabel={collectorLabel} nowMs={nowMs}
          noTrafficInCheckWindow={keyFlowCause?.noTraffic === true}
          limitTone={failing && facts.status === 'down' ? 'error' : 'warning'} />
      ) : null} />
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
        {home?.definition.kind === 'heartbeat' ? <HomeHeartbeatAddress scope={row.scope}
          webhookEndpointId={home.definition.target.webhookEndpointId} /> : null}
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
        <ServiceCheckPlacement row={row} checkId={selectedCheckId ?? settings?.run.check.checkId ?? null} placementSeed={placementSeed} onPlacementChanged={retrySeed} machineDetail={chosen => settings ? (
          <Item
            testID="services.check.settings.from"
            title={t(chosen ? 'contextBar.machine' : `${k}.checkFrom`)}
            subtitle={from ?? undefined}
            {...settingInteraction('from')}
          />
        ) : null} />
        {editField === 'from' ? checkEditor : null}
        {alert ? (
          <Item
            testID="services.check.settings.alert"
            title={t(`${k}.alertAfter`)}
            subtitle={alert}
            {...settingInteraction('alert')}
          />
        ) : null}
        {editField === 'alert' ? checkEditor : null}
        {!home ? null : row.native.observationOnly ? <Item testID="services.check.settings.whenFails" mode="info"
          title={t(`${m}.homeCheck.whenFails`)} subtitle={t(`${m}.homeCheck.nothingStarts`)} subtitleLines={0} />
          : <HomeCheckWhenFailsRow row={row} />}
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
  mono: { ...Typography.mono(), color: theme.colors.text.secondary },
}));
