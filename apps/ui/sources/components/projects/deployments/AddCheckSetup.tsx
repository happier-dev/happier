import * as React from 'react';
import { View } from 'react-native';
import { isActionOutcomeUnknownErrorCodeV1, UNEXPECTED_ACTION_FAILURE_CODES_V1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AUTOMATION_EVENT_WATCHER_NOT_CURRENT, AUTOMATION_EVENT_WATCHER_NOT_OWNED } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import type { PluginUiActionFailureV1 } from '@happier-dev/protocol/plugins/ui/client';
import { createHealthCheckSourceInstanceIdV1, EnvironmentHealthCheckSubjectV1Schema } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { preferWorkflowTriggerHealthSourceV1, readWorkflowTriggerSourceWatcherConflictV1, type WorkflowTriggerHealthSourceV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { DeploymentEnvironmentRefV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentRefV1';
import type { PluginUiOpenAutomationEventRequestV1 } from '@happier-dev/protocol/plugins/ui';
import { PluginEventAutomationEditor } from '@/components/automations/editor/PluginEventAutomationEditor';
import type { PluginEventAutomationSetupSurfaceRefusal } from '@/components/automations/editor/presentPluginEventAutomationSetupSurface';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useActiveHomeAlwaysOnOffer } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { describeWorkflowOperationProblem } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SavedHealthWatcherPinRecovery, useSavedHealthWatcherPin } from './SavedHealthWatcherPinRecovery';
import { showHomeCheckSheet } from './HomeCheckSheet';
import { readAddCheckRefusalRemedyTarget } from './addCheckRefusalRemedy';
import { buildServiceCheckHref } from './deploymentNavigation';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { addWorkflowTrigger, listWorkflowTriggerPage, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useMachineListForServer, useMachineListStatusForServer, useServerScopedMachine } from '@/sync/store/hooks';
import { useMachinePresenceSummaries } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { sync } from '@/sync/sync';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { Modal } from '@/modal';

type Settlement = Parameters<
  NonNullable<
    React.ComponentProps<typeof PluginEventAutomationEditor>['newSourceSetup']
  >['onSettled']
>[0];
type Configured = Extract<Settlement, { kind: 'configured' }>;

function MountedHealthCheckSetup(props: Readonly<{
  lifetime: ServerAccountScopeLifetime;
  seed: PluginUiOpenAutomationEventRequestV1;
  deploymentEnvironment?: DeploymentEnvironmentRefV1;
  onClose: () => void;
}>) {
  const { lifetime, onClose } = props;
  React.useEffect(() => {
    const retirement = lifetime.onRetire(onClose);
    return () => retirement.dispose();
  }, [lifetime, onClose]);
  return <AddCheckSetup {...props} testID="health-check-setup" />;
}

/** Present the same editor used inside Deployment settings from an existing Action surface. */
export function showHealthCheckSetup(lifetime: ServerAccountScopeLifetime, seed: PluginUiOpenAutomationEventRequestV1,
  deploymentEnvironment?: DeploymentEnvironmentRefV1): string {
  return Modal.show({
    component: MountedHealthCheckSetup,
    props: { lifetime, seed, ...(deploymentEnvironment ? { deploymentEnvironment } : {}) },
    closeOnBackdrop: false,
    chrome: { kind: 'card', title: t('projects.deployments.settingsSections.addCheck'), phonePresentation: 'sheet' },
  });
}

type SavedSourceAddress = Pick<WorkflowTriggerHealthSourceV1, 'automationId' | 'triggerId'>;
type SavedSource = SavedSourceAddress & Pick<WorkflowTriggerHealthSourceV1, 'observer'> & { templateVersion: number };
type SavedSourceRead =
  | { kind: 'loading' }
  | { kind: 'ready'; source: SavedSource | null; sources: readonly SavedSourceAddress[] }
  | { kind: 'failed'; failure: PluginUiActionFailureV1 };

function workflowActionFailure(error: unknown): PluginUiActionFailureV1 {
  const workflow = error instanceof WorkflowActionError ? error : null;
  return workflow?.failure ?? {
    ok: false, errorCode: workflow?.rawCode ?? UNEXPECTED_ACTION_FAILURE_CODES_V1[1],
    details: workflow?.rawDetails, requestId: workflow?.requestId,
  };
}

/** Home supports standalone checks and plain new Environment checks. */
function canOfferHomeForNewCheck(seed: PluginUiOpenAutomationEventRequestV1 | undefined): boolean {
  return seed === undefined || (EnvironmentHealthCheckSubjectV1Schema.safeParse(seed.setupInput.subject).success
    && Object.keys(seed.setupInput).every(key => key === 'v' || key === 'subject' || key === 'environmentName'));
}

const NO_CHECK_MACHINE_CANDIDATES: readonly string[] = [];
const readMachineOwnership = (machine: Machine | null) => machine ? !machine.isShared : null;

/** The write owner's typed failure as this host says it: its reason sentence and whether the outcome is known. */
function presentAddCheckWriteFailure(failure: PluginUiActionFailureV1) {
  const unconfirmed = isActionOutcomeUnknownErrorCodeV1(failure.errorCode);
  const presentation = presentActionExecutionFailure(failure,
    t(unconfirmed ? 'errors.scmOutcomeUnknown' : 'common.requestFailed'), { closedCodesOnly: true });
  const reason = failure.errorCode === AUTOMATION_EVENT_WATCHER_NOT_OWNED
    ? t('projects.deployments.monitoring.addCheckCollectorOwnership')
    : failure.errorCode === AUTOMATION_EVENT_WATCHER_NOT_CURRENT
      ? t('workflows.problem.targetUnavailable')
      : failure.errorCode === 'invalid_input' || failure.errorCode === 'content_unavailable'
        ? describeWorkflowOperationProblem(failure.errorCode).message
        : presentation.reason;
  return { unconfirmed, presentation, reason };
}

/**
 * Add check (PAGE-ACCEPT-176 R10-D1): the check's own native form, opened directly on the Machine that runs it, as the
 * one surface. Its Save writes one observation-only trigger while the form stays open and busy; Cancel writes nothing.
 * A refused write goes back to the open form (R17-D3). While the form opens or cannot open, and after a write whose
 * outcome is unknown, this host says which, in place.
 */
export function AddCheckSetup(
  props: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    deploymentEnvironment?: DeploymentEnvironmentRefV1;
    seed: PluginUiOpenAutomationEventRequestV1 | undefined;
    collectorPlacement?: boolean;
    onClose: () => void;
    testID: string;
  }>,
) {
  const { lifetime } = props;
  const router = useRouter();
  const environmentId = props.deploymentEnvironment?.environmentId;
  const seedSourceInstanceId = props.seed?.sourceInstanceId;
  const [sourceRead, setSourceRead] = React.useState<SavedSourceRead>({ kind: 'loading' });
  const [sourceReadAttempt, retrySourceRead] = React.useReducer(value => value + 1, 0);
  React.useEffect(() => {
    if (!seedSourceInstanceId) return;
    const sourceInstanceId = environmentId
      ? createHealthCheckSourceInstanceIdV1({ kind: 'environment', environmentId })
      : seedSourceInstanceId;
    const healthSource = environmentId ? { environmentId } : { sourceInstanceIds: [sourceInstanceId] };
    const controller = new AbortController();
    const { signal } = controller;
    setSourceRead({ kind: 'loading' });
    void listWorkflowTriggerPage({ healthSource },
      { accountLifetime: lifetime, signal }).then(({ healthSources }) => {
      if (signal.aborted || !lifetime.isCurrent()) return;
      const matches = healthSources?.filter(source => source.sourceInstanceId === sourceInstanceId);
      const source = matches?.reduce<WorkflowTriggerHealthSourceV1 | undefined>(preferWorkflowTriggerHealthSourceV1, undefined);
      if (healthSources === undefined || (source && source.templateVersion === undefined)) {
        setSourceRead({ kind: 'failed', failure: { ok: false, errorCode: 'source_unavailable' } });
      } else {
        setSourceRead({ kind: 'ready', source: source?.templateVersion === undefined ? null
          : { automationId: source.automationId, triggerId: source.triggerId, observer: source.observer, templateVersion: source.templateVersion },
          sources: healthSources.map(({ automationId, triggerId }) => ({ automationId, triggerId })) });
      }
    }, error => {
      if (!signal.aborted && lifetime.isCurrent()) setSourceRead({ kind: 'failed', failure: workflowActionFailure(error) });
    });
    return () => controller.abort();
  }, [environmentId, seedSourceInstanceId, lifetime, sourceReadAttempt]);

  // Only a write that may have landed leaves the form: it cannot be corrected and saved again.
  const [unsettledWrite, setUnsettledWrite] = React.useState<PluginUiActionFailureV1 | null>(null);
  const pin = useSavedHealthWatcherPin();
  const save = useEventCallback(async (settlement: Configured): Promise<PluginEventAutomationSetupSurfaceRefusal | undefined> => {
    const refuse = (failure: PluginUiActionFailureV1, reason: string, remedyTarget?: SavedSourceAddress) => ({
      failure, reason, ...(remedyTarget ? { remedy: {
        label: t('projects.deployments.services.openSavedCheck'),
        onPress: () => {
          props.onClose();
          router.push(buildServiceCheckHref({ ...remedyTarget, serverId: lifetime.scope.serverId }) as never);
        },
      } } : {}),
    });
    let source;
    try {
      if (sourceRead.kind !== 'ready') throw new WorkflowActionError({
        message: 'source_unavailable', rawCode: 'source_unavailable',
      });
      const saved = sourceRead.source;
      if (saved) {
        const transport = settlement.trigger.observationTransport;
        const issue = readWorkflowTriggerSourceWatcherConflictV1(saved.observer,
          transport.kind === 'durablePush' ? null : transport.watcherMaterializationRef);
        if (issue) {
          const failure = { ok: false, errorCode: issue.code, details: { issues: [issue] } } as const;
          return refuse(failure, presentAddCheckWriteFailure(failure).reason, saved);
        }
        // Validate the whole native draft against the saved revision from when this sheet opened.
        const { enabled: _enabled, ...trigger } = settlement.trigger;
        const receipt = await updateWorkflowTrigger({ automationId: saved.automationId, triggerId: saved.triggerId,
          expectedRevision: saved.templateVersion, patch: { trigger } }, { accountLifetime: lifetime });
        source = { receipt, triggerId: saved.triggerId };
      } else {
        const receipt = await addWorkflowTrigger(
          { trigger: settlement.trigger,
            observationOnly: { ...settlement.observationOnly,
              ...(props.deploymentEnvironment ? { deploymentEnvironment: props.deploymentEnvironment } : {}) } },
          { accountLifetime: lifetime },
        );
        source = { receipt };
      }
    } catch (error) {
      const failure = workflowActionFailure(error);
      const presented = presentAddCheckWriteFailure(failure);
      if (presented.unconfirmed || failure.effectAttempted === true) {
        setUnsettledWrite(failure);
        return undefined;
      }
      // "Edit the saved source to change its Machine" leads to that saved source (R15).
      const remedyTarget = sourceRead.kind === 'ready'
        ? readAddCheckRefusalRemedyTarget(failure, sourceRead.sources, sourceRead.source) : undefined;
      return refuse(failure, presented.reason, remedyTarget);
    }
    fireAndForget(sync.refreshAutomations());
    await pin.publish({ lifetime, source, onPublished: props.onClose });
    return undefined;
  });
  const onSettled = useEventCallback((settlement: Settlement) => {
    if (settlement.kind !== 'cancelled') return save(settlement);
    if (origin?.from === 'home') return undefined;
    props.onClose();
    return undefined;
  });
  const machineLabel = (machineName: string | null) =>
    machineName ?? t('machine.unnamedMachine');
  const collectorId = props.collectorPlacement ? props.seed?.monitoringMachineId : undefined;
  const serverId = props.lifetime.scope.serverId;
  const ownedCollector = useServerScopedMachine(serverId, collectorId, readMachineOwnership);
  const inventoryStatus = useMachineListStatusForServer(serverId);
  const needsOwnedMachine = Boolean(collectorId) && ownedCollector !== true;
  const offer = useActiveHomeAlwaysOnOffer(serverId, { enabled: canOfferHomeForNewCheck(props.seed) });
  const homeOffered = offer.kind !== 'unavailable';
  const inventory = useMachineListForServer(serverId, needsOwnedMachine || homeOffered, true, 'launch');
  const ownedMachineIds = React.useMemo(() => inventory
    ? inventory.filter(machine => !machine.isShared).map(machine => machine.id)
    : NO_CHECK_MACHINE_CANDIDATES, [inventory]);
  const presence = useMachinePresenceSummaries(serverId, ownedMachineIds, props.lifetime);
  const fallbackMachineId = ownedMachineIds[presence.findIndex(machine => machine.reachability === 'reachable')];
  const needsFallback = needsOwnedMachine && !fallbackMachineId;
  const awaitingOwnedPresence = needsFallback && (inventory === null || presence.some(machine => machine.reachability === 'unknown'));
  const waitingForCollector = needsFallback
    && (inventoryStatus === 'loading' || (inventoryStatus === 'idle' && awaitingOwnedPresence));
  const collectorRefused = needsFallback && inventoryStatus === 'idle' && !awaitingOwnedPresence;
  const seed = React.useMemo(() => {
    if (!seedSourceInstanceId || !props.seed) return undefined;
    return needsOwnedMachine && fallbackMachineId ? { ...props.seed, monitoringMachineId: fallbackMachineId } : props.seed;
  }, [props.seed, needsOwnedMachine, fallbackMachineId, seedSourceInstanceId]);
  const online = presence.some(machine => machine.reachability === 'reachable');
  const presenceRead = online || (inventoryStatus !== 'loading' && inventory !== null
    && !presence.some(machine => machine.reachability === 'unknown'));
  const [origin, setOrigin] = React.useState<{ from: 'home' | 'machine'; draft?: unknown } | null>(null);
  // Decided once, as the sheet opens: a computer that comes or goes later never moves an open form.
  const opensFrom = origin?.from ?? (!homeOffered ? 'machine' : !presenceRead ? null : online ? 'machine' : 'home');
  React.useEffect(() => {
    if (homeOffered && origin === null && opensFrom !== null) setOrigin({ from: opensFrom });
  }, [homeOffered, opensFrom, origin]);
  const fromHome = origin?.from === 'home';
  const openHomeSheet = useEventCallback(() => {
    let next: 'machine' | null = null;
    let retired = false;
    const modalId = showHomeCheckSheet({ lifetime, initialDraft: origin?.draft,
      subject: EnvironmentHealthCheckSubjectV1Schema.safeParse(props.seed?.setupInput.subject).data,
      ...(seed ? { onUseMachine: () => { next = 'machine'; } } : {}),
      onClosed: () => { if (retired) return; if (next) setOrigin({ from: next }); else props.onClose(); } });
    return () => { retired = true; Modal.hide(modalId); };
  });
  React.useEffect(() => fromHome ? openHomeSheet() : undefined, [fromHome, openHomeSheet]);
  const writeFailure = unsettledWrite && presentAddCheckWriteFailure(unsettledWrite);
  return (
    <View testID={props.testID}>
      {pin.recoveryProps ? (
        <SavedHealthWatcherPinRecovery testID={`${props.testID}.pin-recovery`} {...pin.recoveryProps} />
      ) : unsettledWrite && writeFailure ? (
        <SurfaceStateCard
          testID={`${props.testID}.failed`}
          size="line"
          kind="error"
          title={t(writeFailure.unconfirmed ? 'projects.deployments.stateUnknown' : 'projects.deployments.services.addCheckFailed')}
          reason={writeFailure.reason}
          diagnosticCode={unsettledWrite.errorCode}
          diagnosticDetail={writeFailure.presentation.technicalDetails
            .filter(line => line.key !== 'code').map(line => `${line.label} ${line.value}`).join('\n')}
          action={{ label: t('common.close'), onPress: props.onClose }}
        />
      ) : fromHome ? null : seed && sourceRead.kind === 'failed' ? (
        <SurfaceStateCard
          testID={`${props.testID}.unavailable`}
          size="line"
          kind="unavailable"
          title={t('projects.deployments.services.addCheckFailed')}
          reason={presentAddCheckWriteFailure(sourceRead.failure).reason}
          diagnosticCode={sourceRead.failure.errorCode}
          action={{ label: t('common.retry'), onPress: retrySourceRead }}
        />
      ) : collectorRefused ? (
        <SurfaceStateCard
          testID={`${props.testID}.collector-refused`}
          size="line"
          kind="unavailable"
          title={t('projects.deployments.services.addCheckFailed')}
          reason={t('projects.deployments.monitoring.addCheckCollectorOwnership')}
          diagnosticCode={AUTOMATION_EVENT_WATCHER_NOT_CURRENT}
          accessibilitySemantics="alert"
          action={{ label: t('common.close'), onPress: props.onClose }}
        />
      ) : waitingForCollector || opensFrom === null || (seed && sourceRead.kind === 'loading') ? (
        <SurfaceStateCard
          size="line"
          kind="loading"
          title={t('common.loading')}
        />
      ) : seed ? (
        <PluginEventAutomationEditor
          automationId="new"
          clientId="add-check"
          value={null}
          seed={null}
          serverId={props.lifetime.scope.serverId}
          authoringMachineId={seed.monitoringMachineId ?? null}
          newSourceSetup={{
            seed,
            // The sheet is named for what the person is doing, not the Event it enrolls ("Health status changed").
            heading: { title: t('projects.deployments.settingsSections.addCheck'), originLabel: t('projects.deployments.services.checkFrom'),
              ...(homeOffered ? { originAlternative: {
                label: t('projects.deployments.monitoring.homeCheck.useHome', { home: offer.homeName }),
                onPress: draft => setOrigin({ from: 'home', draft: isRecord(draft) ? draft.check : undefined }),
              } } : {}) },
            onSettled,
            waitingTitle: (machineName, phase) => phase === 'applying'
              ? t('projects.deployments.services.addCheckSaving')
              : t('projects.deployments.services.addCheckOpening', {
                machine: machineLabel(machineName),
              }),
            renderUnavailable: (retry, machineName, failure) => {
              const presentation = failure && presentActionExecutionFailure({
                ok: false, errorCode: failure.reason, requestId: failure.requestId,
                message: failure.message, details: failure.details, effectAttempted: failure.effectAttempted,
                failureCause: failure.failureCause, remediation: failure.remediation,
              }, resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: failure.code }).body);
              return <SurfaceStateCard
                testID={`${props.testID}.unavailable`}
                size="line"
                kind="unavailable"
                title={t(
                  'projects.deployments.services.addCheckUnavailableOnMachine',
                  { machine: machineLabel(machineName) },
                )}
                reason={presentation?.reason}
                diagnosticCode={failure?.code}
                diagnosticDetail={presentation?.technicalDetails
                  .filter(line => line.key !== 'code').map(line => `${line.label} ${line.value}`).join('\n')}
                action={failure?.retryable === false
                  ? { label: t('common.close'), onPress: props.onClose }
                  : { label: t('common.retry'), onPress: retry }}
              />;
            },
          }}
          onComplete={() => {}}
          onCancel={props.onClose}
        />
      ) : (
        <SurfaceStateCard
          testID={`${props.testID}.unavailable`}
          size="line"
          kind="unavailable"
          title={t(
            'projects.deployments.services.addCheckUnavailableOnMachine',
            { machine: t('machine.unnamedMachine') },
          )}
        />
      )}
    </View>
  );
}
