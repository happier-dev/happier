import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import {
  buildTelemetrySamplingVariablesV1,
  resolveTelemetryCollectorSelectionV1,
  selectDeploymentRuntimeTargetLinkV1,
  supportsManagedTelemetryCollectorV1,
} from '@happier-dev/deployments';
import type { DeploymentBindingsSetResultV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { resolveDeploymentTelemetryCapabilitiesV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { buildDatabaseFindingBriefV1 } from '@happier-dev/plugins-database-workbench/finding-brief';
import {
  DATABASE_TELEMETRY_MACHINE_ROLE_CATALOG_V1,
  DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1,
  isMachineRoleActiveV1,
} from '@happier-dev/protocol/machines/roles/machineRolesV1';
import { useMachineRolesEditor } from '@/components/machines/security/useMachineRolesEditor';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CopyIconButton } from '@/components/ui/copy/CopyIconButton';
import { SessionMachineField } from '@/components/sessions/new/placement/SessionPlacementChips';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { showStoreAppPreparation } from '@/components/store/StoreAppPreparation';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useMachinePresenceNowMs } from '@/hooks/machine/useMachinePresenceNowMs';
import { useTeamSharedMachines } from '@/hooks/teams/useTeamSharedMachines';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { readProjectDeploymentDefaults } from '@/sync/api/projects/projectDeploymentDefaults';
import { isMachineOnline } from '@/sync/domains/machines/reachability/machinePresence';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useMachineListForServer } from '@/sync/store/hooks';
import { useMachineMissing } from '@/sync/store/machineListing';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

const SAMPLING_PERCENT_FORMAT_OPTIONS: Intl.NumberFormatOptions = Object.freeze({ style: 'percent', maximumFractionDigits: 2 });
import type { DeploymentUiBindingsInput, DeploymentUiTelemetryInput, DeploymentUiTelemetryResult } from './deploymentActions';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readDeploymentRefusalRecovery } from './deploymentPresentation';
import { readDeploymentActionError } from './deploymentActionOutcome';
import { readDeploymentFailureRecovery } from './deploymentPresentation';
import { DeploymentPosthogProjectCard, type DeploymentPosthogProjectDraft, type DeploymentPosthogReads } from './DeploymentPosthogProjectCard';
import { deploymentSheetStyles, showDeploymentSheet } from './deploymentSheet';
import { useDeploymentTelemetryBrief } from './useDeploymentTelemetryBrief';
import { createDeploymentReadTransport, type PublicCollectorDomainPage } from './deploymentReadTransport';
import type { TelemetryCaptureReads } from './telemetryCaptureReads';
import { ProductEventsSnippet, readProductEventsEndpoint, type ProductEventsEndpoint } from './productAnalytics/ProductEventsSnippet';
import { formatTelemetryCapabilityStatus } from './telemetryCapabilityStatus';
import { useOpenTelemetryRegressionWorkflow } from './useOpenTelemetryRegressionWorkflow';
import { useDeploymentProviderVariables } from './useDeploymentProviderVariables';

export type DeploymentTelemetrySheetInput = Readonly<{
  detail: DeploymentEnvironmentDetailV1;
  lifetime: ServerAccountScopeLifetime;
  environmentName: string;
  appAuthoredSampling?: boolean;
  readCaptureStatus?: TelemetryCaptureReads['status'];
  /** The Environment's `setTelemetry` Action callback (deploymentActions), at the revision this sheet read. */
  setTelemetry: (input: DeploymentUiTelemetryInput, expectedRevision?: number) => Promise<DeploymentUiTelemetryResult>;
  setBindings: (input: DeploymentUiBindingsInput) => Promise<DeploymentBindingsSetResultV1>;
  /** The Action settled: the Environment re-reads its revision and the tab says what applies next. */
  onSaved: (result: Extract<SaveResult, { ok: true }>) => void;
  /** A partial refusal already committed a newer Home revision; the parent can refresh in the background while the sheet stays open for Retry. */
  onRevisionChanged?: () => void;
  onApproval?: (artifactId: string) => void;
  eventsEndpoint?: ProductEventsEndpoint;
  /** Where the person's PostHog accounts and their projects are read; the Home's own reads when left out. */
  posthogReads?: DeploymentPosthogReads;
}>;

const NO_MACHINES: readonly never[] = Object.freeze([]);
type SaveResult = DeploymentUiTelemetryResult | DeploymentBindingsSetResultV1;
type Refusal = Readonly<{ /** What was sent: the PostHog project alone, or after everything else was saved. */ part?: 'posthog' | 'posthogAfterRest'; error: string; details?: unknown; failureCause?: ActionExecuteFailure['failureCause'] }>;

function readSavedRevision(details: unknown): number | null {
  if (!details || typeof details !== 'object' || Array.isArray(details) || !('revision' in details)) return null;
  return typeof details.revision === 'number' && Number.isInteger(details.revision) && details.revision >= 0
    ? details.revision
    : null;
}

function refusalText(error: string | null): string | null {
  if (error === null) return null;
  if (
    error === 'collector_required' ||
    error === 'telemetry_role_inactive' ||
    error === 'machine_unavailable' ||
    error === 'hosted_analytics_not_included' ||
    error === 'hosted_analytics_not_configured' ||
    error === 'plan_config_unavailable'
  ) {
    return t(`deploymentTelemetry.sheet.refused.${error}`);
  }
  return t('deploymentTelemetry.sheet.refused.other');
}

/**
 * The Environment's one telemetry sheet (P7 J1): the collector and three independent capability choices,
 * saved through `deployments.environments.telemetry.set`. Requests and queries is the collector itself:
 * turning it off clears the collector. The Action owns placement, role, deletion and hosted eligibility.
 */
export function DeploymentTelemetrySheet(
  props: DeploymentTelemetrySheetInput & CustomModalInjectedProps,
) {
  const { detail, lifetime } = props;
  const { opening: openingRegression, open: openRegressionWorkflow } = useOpenTelemetryRegressionWorkflow(lifetime, detail.environment);
  const openRegression = async () => {
    if (await openRegressionWorkflow()) props.onClose();
  };
  const environment = detail.environment;
  const setUp = Boolean(environment.telemetryMachineId);
  const supportsManagedRequests = supportsManagedTelemetryCollectorV1(selectDeploymentRuntimeTargetLinkV1(detail));
  const [requests, setRequests] = React.useState(setUp);
  const allMachines =
    useMachineListForServer(lifetime.scope.serverId) ?? NO_MACHINES;
  const teamId = environment.owner.kind === 'team' ? environment.owner.teamId : null;
  const teamAddress = React.useMemo(
    () => (teamId === null ? null : { serverId: lifetime.scope.serverId, teamId }),
    [lifetime.scope.serverId, teamId],
  );
  const teamSharedMachines = useTeamSharedMachines({
    scope: lifetime.scope,
    address: teamAddress,
    enabled: requests && teamAddress !== null,
  });
  const teamGrantedMachineIds = React.useMemo(() => {
    if (teamId === null) return null;
    return new Set(
      teamSharedMachines.rows
        .filter((row) => row.sharedWithTeamScope === 'team' || row.sharedWithTeamScope === 'team_and_group')
        .map((row) => row.machineId),
    );
  }, [teamId, teamSharedMachines.rows]);
  // Only Machines whose Telemetry role is on (and for Team-owned Sources, granted to that Team) can collect; the Action refuses any other.
  const collectors = React.useMemo(
    () =>
      allMachines.filter(
        (machine) =>
          (teamGrantedMachineIds === null || teamGrantedMachineIds.has(machine.id)) &&
          isMachineRoleActiveV1(
            machine.metadata,
            DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1,
            DATABASE_TELEMETRY_MACHINE_ROLE_CATALOG_V1,
          ),
      ),
    [allMachines, teamGrantedMachineIds],
  );
  const canManage = environment.capabilities.manageBindings;
  // The deployment owner's own read names the destinations this target still owns on a reopen; the Save response is not kept.
  const liveDestinations = useDeploymentProviderVariables({
    lifetime, active: setUp && canManage, projectSourceId: environment.projectSourceId,
    environmentId: environment.id, targetLinkId: environment.runtimeTargetLinkId,
  }).value?.telemetryDestinations;
  const selection = resolveTelemetryCollectorSelectionV1({ environment, targetLinks: detail.targetLinks });
  const offerTeamCollector = selection.kind === 'collector_required' && selection.recovery === 'deploy_collector';
  const [collectorId, setCollectorId] = React.useState<string | null>(environment.telemetryMachineId ?? null);
  React.useEffect(() => {
    if (!requests || setUp || !canManage || environment.owner.kind === 'team') return;
    const cancellation = new AbortController();
    const retirement = lifetime.onRetire(() => cancellation.abort());
    void readProjectDeploymentDefaults(lifetime, environment.projectSourceId, cancellation.signal).then(({ preferences }) => {
      if (cancellation.signal.aborted) return;
      const proposed = resolveTelemetryCollectorSelectionV1({
        environment, targetLinks: detail.targetLinks, projectDefaultMachineId: preferences.telemetryMachineId,
      });
      if (proposed.kind === 'selected') setCollectorId(selected => selected ?? proposed.machineId);
    }, () => {
      // Without a readable Project default, the picker still lets the person choose explicitly.
    });
    return () => { cancellation.abort(); retirement.dispose(); };
  }, [requests, setUp, canManage, environment, detail.targetLinks, lifetime]);
  const initial = resolveDeploymentTelemetryCapabilitiesV1(
    detail.content?.telemetry,
  );
  const [exceptions, setExceptions] = React.useState(initial.exceptions);
  const [appLlmCost, setAppLlmCost] = React.useState(initial.appLlmCost);
  const [metrics, setMetrics] = React.useState(initial.metrics);
  const [events, setEvents] = React.useState(initial.events);
  const { readCaptureStatus } = props;
  const [capabilityLastSampleAt, setCapabilityLastSampleAt] = React.useState<
    Awaited<ReturnType<TelemetryCaptureReads['status']>>['capabilityLastSampleAt']
  >();
  React.useEffect(() => {
    if (!readCaptureStatus) return;
    const cancellation = new AbortController();
    const retirement = lifetime.onRetire(() => cancellation.abort());
    void readCaptureStatus(cancellation.signal).then(status => {
      if (!cancellation.signal.aborted) setCapabilityLastSampleAt(status.capabilityLastSampleAt);
    }, () => {
      // Settings remain editable when collector status is unavailable.
    });
    return () => { cancellation.abort(); retirement.dispose(); };
  }, [lifetime, readCaptureStatus]);

  const capabilitySubtitle = (
    description: string, capability: keyof NonNullable<typeof capabilityLastSampleAt>, enabled: boolean,
  ) => {
    const at = requests && enabled && collectorId === environment.telemetryMachineId
      ? capabilityLastSampleAt?.[capability]
      : undefined;
    if (at === undefined) return description;
    return [description, formatTelemetryCapabilityStatus(at)].join('\n');
  };
  const [posthog, setPosthog] = React.useState<DeploymentPosthogProjectDraft>(undefined);
  // What the last save of this sheet already carries, so a refused PostHog project is sent again alone.
  const measured = JSON.stringify([requests, collectorId, exceptions, appLlmCost, metrics, events]);
  const [savedMeasured, setSavedMeasured] = React.useState(measured);
  const savedRest = React.useRef<Extract<SaveResult, { ok: true }> | null>(null);
  const posthogAlone = posthog !== undefined && measured === savedMeasured;
  const [saving, setSaving] = React.useState(false);
  const [refusal, setRefusal] = React.useState<Refusal | null>(null);
  const [savedRevision, setSavedRevision] = React.useState<number | null>(null);
  const currentRevision = savedRevision ?? environment.revision;
  const [publicDomainChoice, setPublicDomainChoice] = React.useState<{
    machineId: string;
    domain?: DeploymentUiTelemetryInput['publicCollectorDomain'];
  } | null>(null);
  const needsPublicDomain = publicDomainChoice !== null && publicDomainChoice.machineId === collectorId;
  const publicCollectorDomain = needsPublicDomain ? publicDomainChoice.domain : undefined;
  // The previous collector deletes what it kept when it is replaced or turned off: one in-place confirmation.
  const [confirmingDelete, setConfirmingDelete] = React.useState(false);
  const accountMode = useAccountEncryptionMode();
  const name = (machineId: string | null | undefined) => {
    if (!machineId) return null;
    const machine = allMachines.find((candidate) => candidate.id === machineId);
    return machine
      ? getMachineDisplayName(machine, allMachines)
      : t('projects.deployments.aMachine');
  };
  const ready = requests
    ? collectorId !== null && (!needsPublicDomain || publicCollectorDomain !== undefined)
    : setUp || events || initial.events;
  const change =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setRefusal(null);
      setConfirmingDelete(false);
    };
  // One brief for both entries: the Save that needs Wrangler, and a reopened sheet that still owns destinations.
  const showWranglerBrief = (machineId: string, destinations: Parameters<typeof buildDatabaseFindingBriefV1>[2]) => {
    const serverId = lifetime.scope.serverId;
    const brief = buildDatabaseFindingBriefV1({
      kind: 'add_telemetry',
      environment: { serverId, projectSourceId: environment.projectSourceId, environmentId: environment.id },
      sourceScope: { serverId, machineId },
    }, undefined, destinations);
    showDeploymentSheet({
      title: t('deploymentTelemetry.sheet.wranglerTitle'),
      testID: 'project-deployments.telemetry.wrangler',
      component: WranglerSetupBrief,
      props: { lifetime, brief },
    });
  };
  const recordRefusal = (next: Refusal) => {
    const nextRevision = readSavedRevision(next.details);
    if (nextRevision !== null && nextRevision !== currentRevision) {
      setSavedRevision(nextRevision);
      props.onRevisionChanged?.();
    }
    setRefusal(next);
  };
  const invokeSetTelemetry = (input: DeploymentUiTelemetryInput, revision = savedRevision) =>
    revision === null ? props.setTelemetry(input) : props.setTelemetry(input, revision);
  const submit = async (press: () => Promise<SaveResult | null>, briefCollectorId = collectorId, part?: () => Refusal['part']) => {
    if (saving || !canManage) return;
    setSaving(true);
    setRefusal(null);
    try {
      const result = await press();
      if (result === null) return;
      if (result.ok) {
        props.onClose();
        props.onSaved(result);
        if ('state' in result && result.state === 'wrangler_required') {
          if (!briefCollectorId) {
            Modal.alert(t('deploymentTelemetry.sheet.wranglerTitle'), t('deploymentTelemetry.sheet.wranglerBody'));
            return;
          }
          showWranglerBrief(briefCollectorId, result.destinations);
        }
        return;
      }
      if (result.error === 'telemetry_deletion_confirmation_required') {
        setConfirmingDelete(true);
      } else if (result.error === 'collector_public_domain_required' && collectorId) {
        setPublicDomainChoice({ machineId: collectorId });
      } else recordRefusal({ ...result, part: part?.() });
    } catch (error) {
      const outcome = readDeploymentActionError(error);
      if (outcome.kind === 'approval') {
        // The PostHog project was never sent: it stays here, to be saved by itself.
        if (part && part() === undefined) {
          setSavedMeasured(measured);
          setRefusal({ part: 'posthog', error: 'approval_pending' });
        } else props.onClose();
        props.onApproval?.(outcome.artifactId);
      } else if (outcome.kind === 'refused') {
        recordRefusal({ part: part?.(), error: outcome.code, details: outcome.failure?.details, failureCause: outcome.failure?.failureCause });
      }
    } finally {
      setSaving(false);
    }
  };
  const measuredInput = (): DeploymentUiTelemetryInput => !requests && !setUp ? { hostedEvents: events } : {
    collector: requests && collectorId ? { machineId: collectorId } : null,
    ...(requests ? { capabilities: { metrics, appLlmCost, exceptions, events } }
      : events || initial.events ? { capabilities: { events } } : {}),
    ...(requests && publicCollectorDomain ? { publicCollectorDomain } : {}),
    ...(confirmingDelete ? { confirmDelete: true as const } : {}),
  };
  const save = () => {
    if (posthog === 'incomplete' || (!ready && !posthogAlone)) return;
    if (posthog === undefined) {
      void submit(() => invokeSetTelemetry(measuredInput()));
      return;
    }
    // The Home takes the PostHog project in a request of its own, after what is measured.
    let part: Refusal['part'] = savedRest.current ? 'posthogAfterRest' : 'posthog';
    void submit(async () => {
      let revision = savedRevision;
      if (!posthogAlone) {
        part = undefined;
        const rest = await invokeSetTelemetry(measuredInput());
        if (!rest.ok) return rest;
        part = 'posthogAfterRest';
        savedRest.current = rest;
        revision = rest.revision;
        setSavedRevision(rest.revision);
        setSavedMeasured(measured);
        setConfirmingDelete(false);
        props.onRevisionChanged?.();
      }
      const chosen = await invokeSetTelemetry({ posthogProject: posthog }, revision);
      return chosen.ok && savedRest.current ? { ...savedRest.current, revision: chosen.revision } : chosen;
    }, collectorId, () => part);
  };
  const sampleVariable = (key: string) => (detail.content?.bindings ?? []).find(binding =>
    binding.purpose === 'variable' && binding.phase === 'runtime' && binding.name === key);
  const sampler = sampleVariable('OTEL_TRACES_SAMPLER');
  const samplerArg = sampleVariable('OTEL_TRACES_SAMPLER_ARG');
  const samplingInVariables = [sampler, samplerArg].some(binding =>
    binding?.purpose === 'variable' && binding.managedBy !== 'telemetry');
  const ratio = samplerArg?.purpose === 'variable' && samplerArg.source.kind === 'value'
    ? Number(samplerArg.source.value)
    : null;
  const samplingDetail = samplingInVariables
    ? t('deploymentTelemetry.sheet.samplingVariables')
    : ratio === null
      ? t('deploymentTelemetry.sheet.samplingUnset')
      : t('deploymentTelemetry.sheet.samplingSet', {
          percent: formatWithCachedNumberFormatter(ratio, undefined, SAMPLING_PERCENT_FORMAT_OPTIONS),
        });
  const appliedSampling = props.appAuthoredSampling ? t('deploymentTelemetry.sheet.samplingAuthored') : null;
  const samplingSubtitle = appliedSampling && (samplingInVariables || ratio !== null)
    ? `${appliedSampling}\n${samplingDetail}`
    : appliedSampling ?? samplingDetail;
  const editSampling = () => submit(async () => {
    const entered = await Modal.prompt(t('deploymentTelemetry.sheet.sampling'), t('deploymentTelemetry.sheet.samplingPrompt'), {
      inputType: 'numeric', defaultValue: ratio === null ? undefined : String(ratio * 100),
      confirmText: t('common.save'),
    });
    if (entered === null) return null;
    const percent = Number(entered.trim().replace(',', '.'));
    if (!entered.trim() || !Number.isFinite(percent) || percent < 0 || percent > 100) {
      Modal.alert(t('deploymentTelemetry.sheet.sampling'), t('deploymentTelemetry.sheet.samplingPrompt'));
      return null;
    }
    return await props.setBindings({
      environmentId: environment.id, expectedRevision: currentRevision, remove: [],
      set: Object.entries(buildTelemetrySamplingVariablesV1(percent / 100)).map(([name, value]) => ({
        name, purpose: 'variable', phase: 'runtime', managedBy: 'telemetry', source: { kind: 'value', value },
      })),
    });
  });
  const collectorMissing = useMachineMissing(lifetime.scope.serverId, collectorId);
  const collectorName = collectorMissing ? null : name(collectorId);
  const onSave = useEventCallback(save);
  const saveTitle = confirmingDelete
    ? t('deploymentTelemetry.sheet.deleteAndSave')
    : t('deploymentTelemetry.sheet.save');
  const saveDisabled = saving || posthog === 'incomplete' || (!ready && !posthogAlone) || !canManage;
  // D30: raw telemetry stays on the collector; native issue metadata is Account data, said by Account mode.
  const keptNote = requests && exceptions && collectorName
    ? (accountMode === 'plain'
      ? t('deploymentTelemetry.sheet.keptPlain', { machine: collectorName })
      : t('deploymentTelemetry.sheet.keptEncrypted', { machine: collectorName }))
    : null;
  const footer = React.useMemo(() => !canManage ? (
    <ModalCardFooterActions phoneCancel cancel={{ onPress: props.onClose, title: t('common.close'), display: 'secondary', testID: 'project-deployments.telemetry.cancel' }} />
  ) : (
    <ModalCardFooterActions
      cancel={{
        onPress: props.onClose,
        disabled: saving,
        testID: 'project-deployments.telemetry.cancel',
      }}
      note={keptNote}
      noteTestID="project-deployments.telemetry.kept"
    >
      <RoundButton
        testID="project-deployments.telemetry.save"
        size="normal"
        title={saveTitle}
        loading={saving}
        disabled={saveDisabled}
        onPress={onSave}
      />
    </ModalCardFooterActions>
  ), [canManage, props.onClose, saving, saveTitle, saveDisabled, onSave, keptNote]);
  const chrome = React.useMemo(() => ({ kind: 'card' as const, footer }), [footer]);
  useModalCardChrome(props.setChrome, chrome);
  React.useEffect(() => () => props.setChrome?.(null), [props.setChrome]);
  const refused = refusal?.part ? t(refusal.part === 'posthog' ? 'visitorVersions.posthogNotSaved' : 'visitorVersions.posthogNotSavedRest')
    : refusalText(refusal?.error ?? null);
  const rejectedMachineId = refusal?.error === 'telemetry_role_inactive'
    && refusal.details && typeof refusal.details === 'object' && 'machineId' in refusal.details
    ? refusal.details.machineId : null;
  // The Machine can publish the new role before its RPC reply. Keep the
  // editor mounted for the selected Machine so that publication cannot cancel the Action.
  const recoveryMachine = canManage && requests
    ? allMachines.find(machine => machine.id === (rejectedMachineId ?? collectorId))
    : undefined;
  return (
    <ListPresentationProvider value="page" pageInsets="contained">
      <View
        testID="project-deployments.telemetry.sheet-body"
        style={deploymentSheetStyles.body}
      >
        {canManage ? null : (
          <SurfaceStateCard
            testID="project-deployments.telemetry.no-access"
            size="line"
            kind="unavailable"
            title={t('deploymentTelemetry.sheet.noAccess')}
          />
        )}
        {requests ? <ItemGroup
          title={t('deploymentTelemetry.sheet.collector')}
          description={
            environment.owner.kind === 'team'
              ? t('deploymentTelemetry.sheet.team')
              : collectors.length === 0
                ? t('deploymentTelemetry.sheet.noCollector')
                : t('deploymentTelemetry.sheet.collectorDescription')
          }
        >
          <SessionMachineField
            testID="project-deployments.telemetry.collector"
            serverId={lifetime.scope.serverId}
            machines={collectors}
            machineId={collectorId}
            machineName={collectorMissing ? t('newSession.machineUnavailableStatus') : collectorName}
            title={t('deploymentTelemetry.sheet.machine')}
            awayMachinesChoosable
            disabled={saving || !canManage || !requests}
            onSelectMachine={(machine) => change(setCollectorId)(machine.id)}
          />
          {recoveryMachine ? (
            <CollectorRoleRecovery key={recoveryMachine.id} machine={recoveryMachine} environment={environment} onDraftOpened={props.onClose}
              machineName={getMachineDisplayName(recoveryMachine, allMachines)} lifetime={lifetime}
              disabled={saving} onEnabled={() => setRefusal(null)} />
          ) : null}
          {offerTeamCollector && requests && canManage ? (
            <Item
              testID="project-deployments.telemetry.deploy-collector"
              title={t('deploymentTelemetry.sheet.deployCollector')}
              disabled={saving}
              onPress={() => {
                props.onClose();
                showStoreAppPreparation({
                  selection: { sourceId: 'happier.deployment.templates/data-services', itemId: 'telemetry-collector' },
                  lifetime, projectSourceId: environment.projectSourceId,
                  name: t('deploymentTelemetry.sheet.deployCollector'),
                });
              }}
            />
          ) : null}
          {setUp && canManage ? (
            <Item
              testID="project-deployments.telemetry.rotate"
              title={t('deploymentTelemetry.sheet.rotate')}
              subtitle={t('deploymentTelemetry.sheet.rotateDescription')}
              disabled={saving}
              onPress={() => { void submit(() => invokeSetTelemetry({ rotate: true }), environment.telemetryMachineId ?? null); }}
            />
          ) : null}
          {setUp && canManage && environment.telemetryMachineId && liveDestinations?.length ? (
            <Item
              testID="project-deployments.telemetry.wrangler.open"
              title={t('deploymentTelemetry.sheet.wranglerTitle')}
              disabled={saving}
              onPress={() => {
                props.onClose();
                showWranglerBrief(environment.telemetryMachineId!, liveDestinations);
              }}
            />
          ) : null}
        </ItemGroup> : null}
        {canManage && requests && needsPublicDomain && collectorId ? (
          <ItemGroup title={t('deploymentTelemetry.sheet.collectorPublicDomain')}>
            <CollectorPublicDomainPicker key={collectorId} lifetime={lifetime} machineId={collectorId}
              serverId={environment.serverId} selected={publicCollectorDomain?.domainId}
              disabled={saving} onSelect={domain => setPublicDomainChoice({ machineId: collectorId, domain })} />
          </ItemGroup>
        ) : null}
        <ItemGroup title={t('deploymentTelemetry.sheet.record')}>
          {supportsManagedRequests || setUp ? (
            <>
              <Item
                testID="project-deployments.telemetry.requests"
                title={t('deploymentTelemetry.sheet.requests')}
                subtitle={t('deploymentTelemetry.sheet.requestsDescription')}
                disabled={saving || !canManage}
                rightElement={
                  <Switch
                    testID="project-deployments.telemetry.requests.switch"
                    value={requests}
                    onValueChange={change(setRequests)}
                    disabled={saving || !canManage}
                  />
                }
              />
              <Item
                testID="project-deployments.telemetry.exceptions"
                title={t('deploymentTelemetry.sheet.exceptions')}
                subtitle={capabilitySubtitle(t('deploymentTelemetry.sheet.exceptionsDescription'), 'exceptions', exceptions)}
                disabled={saving || !canManage || !requests}
                rightElement={
                  <Switch
                    value={requests && exceptions}
                    onValueChange={change(setExceptions)}
                    disabled={saving || !canManage || !requests}
                  />
                }
              />
              <Item
                testID="project-deployments.telemetry.llm"
                title={t('deploymentTelemetry.sheet.llm')}
                subtitle={capabilitySubtitle(t('deploymentTelemetry.sheet.llmDescription'), 'appLlmCost', appLlmCost)}
                disabled={saving || !canManage || !requests}
                rightElement={
                  <Switch
                    value={requests && appLlmCost}
                    onValueChange={change(setAppLlmCost)}
                    disabled={saving || !canManage || !requests}
                  />
                }
              />
              <Item
                testID="project-deployments.telemetry.metrics"
                title={t('deploymentTelemetry.sheet.metrics')}
                subtitle={capabilitySubtitle(t('deploymentTelemetry.sheet.metricsDescription'), 'metrics', metrics)}
                disabled={saving || !canManage || !requests}
                rightElement={
                  <Switch
                    value={requests && metrics}
                    onValueChange={change(setMetrics)}
                    disabled={saving || !canManage || !requests}
                  />
                }
              />
            </>
          ) : null}
          <Item
            testID="project-deployments.telemetry.events"
            title={t('deploymentTelemetry.product.sheet.events')}
            subtitle={t('deploymentTelemetry.product.sheet.eventsDescription')}
            disabled={saving || !canManage}
            rightElement={
              <Switch
                testID="project-deployments.telemetry.events.switch"
                value={events}
                onValueChange={change(setEvents)}
                disabled={saving || !canManage}
              />
            }
          />
          {events ? (
            // Saved and on, the snippet is the next step: the app sends its first event with it (BRIEF §9).
            <View style={styles.snippet} testID="project-deployments.telemetry.events.snippet">
              <Text variant="meta" style={styles.snippetTitle}>{t('deploymentTelemetry.product.sheet.snippet')}</Text>
              <ProductEventsSnippet endpoint={props.eventsEndpoint ?? readProductEventsEndpoint(detail.content)} testID="project-deployments.telemetry.events.code" />
            </View>
          ) : null}
          {requests && !offerTeamCollector ? (
            <Item
              testID="project-deployments.telemetry.sampling"
              title={t('deploymentTelemetry.sheet.sampling')}
              subtitle={samplingSubtitle}
              subtitleLines={appliedSampling ? 0 : undefined}
              detail={canManage && !samplingInVariables ? ratio === null ? t('deploymentTelemetry.sheet.samplingLower') : t('common.edit') : undefined}
              disabled={saving || !canManage || samplingInVariables}
              onPress={canManage && !samplingInVariables ? () => { void editSampling(); } : undefined}
            />
          ) : null}
        </ItemGroup>
        {/* Regression is not a stored choice (P7 J3): it opens the prefilled Workflow, whose Save and arm are its opt-in. */}
        {setUp ? (
          <ItemGroup title={t('deploymentTelemetry.sheet.afterDeploy')}>
            <Item
              testID="project-deployments.telemetry.regression"
              title={t('deploymentTelemetry.sheet.regression')}
              subtitle={t('deploymentTelemetry.sheet.regressionDescription')}
              detail={t('deploymentTelemetry.sheet.regressionAction')}
              disabled={saving || openingRegression}
              onPress={() => { void openRegression(); }}
            />
          </ItemGroup>
        ) : null}
        <DeploymentPosthogProjectCard lifetime={lifetime} environmentName={props.environmentName} saved={detail.content?.posthogProject ?? null} draft={posthog}
          onChange={(next) => { setPosthog(next); setRefusal(null); }} canManage={canManage} disabled={saving} reads={props.posthogReads} />
        {confirmingDelete ? (
          <SurfaceStateCard
            testID="project-deployments.telemetry.confirm-delete"
            size="line"
            kind="warning"
            title={t('deploymentTelemetry.sheet.confirmDeleteTitle')}
            reason={t('deploymentTelemetry.sheet.confirmDelete', {
              machine:
                name(environment.telemetryMachineId) ??
                t('projects.deployments.aMachine'),
            })}
          />
        ) : null}
        {refused ? (
          <SurfaceStateCard
            testID="project-deployments.telemetry.refused"
            size="line"
            kind="unavailable"
            title={refused}
            diagnosticCode={refusal?.error}
            reason={refusal && (refusal.part || refused === t('deploymentTelemetry.sheet.refused.other'))
              ? readDeploymentRefusalRecovery(refusal.error, refusal.details, undefined, refusal.failureCause?.errorCode,
                { failureCause: refusal.failureCause })?.remedy
                ?? readDeploymentFailureRecovery(refusal.error, refusal.details).remedy : undefined}
          />
        ) : null}
        {props.setChrome ? null : footer}
      </View>
    </ListPresentationProvider>
  );
}

function WranglerSetupBrief({ lifetime, brief, onClose, setChrome }: CustomModalInjectedProps & Readonly<{
  lifetime: ServerAccountScopeLifetime;
  brief: ReturnType<typeof buildDatabaseFindingBriefV1>;
}>) {
  const { openingBrief, openBrief } = useDeploymentTelemetryBrief(lifetime, brief);
  const send = useEventCallback(async () => { if (await openBrief(() => brief)) onClose(); });
  const footer = React.useMemo(() => (
    <ModalCardFooterActions cancel={{ onPress: onClose, title: t('common.close') }}
      lead={<CopyIconButton text={brief.text} testID="project-deployments.telemetry.wrangler.copy" />}>
      <RoundButton testID="project-deployments.telemetry.wrangler.send" title={t('deploymentTelemetry.request.investigate')}
        onPress={send} disabled={openingBrief} loading={openingBrief} />
    </ModalCardFooterActions>
  ), [brief.text, onClose, openingBrief, send]);
  const chrome = React.useMemo(() => ({ kind: 'card' as const, footer }), [footer]);
  useModalCardChrome(setChrome, chrome);
  return <View style={deploymentSheetStyles.body}>
    <Text selectable variant="body">{brief.text}</Text>
  </View>;
}

function CollectorRoleRecovery({ machine, machineName, lifetime, environment, disabled, onEnabled, onDraftOpened }: Readonly<{
  machine: Machine;
  machineName: string;
  lifetime: ServerAccountScopeLifetime;
  disabled: boolean;
  environment: DeploymentEnvironmentDetailV1['environment'];
  onEnabled: () => void;
  onDraftOpened: () => void;
}>) {
  const now = useMachinePresenceNowMs(React.useMemo(() => [machine], [machine]));
  const roles = useMachineRolesEditor({ scope: lifetime.scope, machine, machineName, online: isMachineOnline(machine, now) });
  const { openBrief, openingBrief } = useDeploymentTelemetryBrief(lifetime, environment);
  if (roles.list.status !== 'ready' || !roles.list.roles.some(role => role.id === DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1)) return null;
  if (roles.shownActive.has(DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1)) return null;
  if (!roles.canManage) return <Item
    testID="project-deployments.telemetry.ask-role-owner"
    title={t('deploymentTelemetry.sheet.askRoleOwner')}
    disabled={disabled || openingBrief}
    onPress={async () => {
      const { serverId } = lifetime.scope;
      const opened = await openBrief(() => ({
        kind: 'collector_role_recovery',
        environment: { serverId, projectSourceId: environment.projectSourceId, environmentId: environment.id },
        sourceScope: { serverId, machineId: machine.id },
        roleId: DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1,
      }));
      if (opened) onDraftOpened();
    }}
  />;
  return <Item
    testID="project-deployments.telemetry.enable-role"
    title={t('deploymentTelemetry.sheet.enableRole')}
    subtitle={roles.readOnlyReason ?? machineName}
    disabled={disabled || roles.busy || roles.readOnlyReason !== null}
    onPress={async () => {
      if (await roles.setRole(DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1, true)) onEnabled();
    }}
  />;
}

function CollectorPublicDomainPicker({ lifetime, serverId, machineId, selected, disabled, onSelect }: Readonly<{
  lifetime: ServerAccountScopeLifetime;
  serverId: string;
  machineId: string;
  selected?: string;
  disabled: boolean;
  onSelect(domain: NonNullable<DeploymentUiTelemetryInput['publicCollectorDomain']>): void;
}>) {
  const [query, setQuery] = React.useState<{ cursor?: string; app?: NonNullable<PublicCollectorDomainPage['app']> }>({});
  const [page, setPage] = React.useState<PublicCollectorDomainPage | null>(null);
  const [failure, setFailure] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  React.useEffect(() => {
    const cancellation = new AbortController();
    const retirement = lifetime.onRetire(() => cancellation.abort());
    void createDeploymentReadTransport(lifetime).listPublicCollectorDomains(lifetime.scope,
      { serverId, machineId, ...query }, { signal: cancellation.signal }).then(result => {
      if (cancellation.signal.aborted) return;
      setLoading(false);
      setFailure(!result.ok);
      if (result.ok) setPage(previous => ({ ...result.value, items: [...(previous?.items ?? []), ...result.value.items] }));
    });
    return () => { cancellation.abort(); retirement.dispose(); };
  }, [lifetime, serverId, machineId, query]);
  const load = (cursor?: string) => {
    setLoading(true);
    setFailure(false);
    setQuery({ cursor, ...(page?.app ? { app: page.app } : {}) });
  };
  const app = page?.app;
  return (
    <>
      {page && app ? page.items.map(domain => (
        <Item key={domain.domainId} testID={`project-deployments.telemetry.public-domain.${domain.domainId}`}
          title={domain.endpoint} selected={selected === domain.domainId} accessibilityRole="radio" showChevron={false}
          disabled={disabled} onPress={() => onSelect({ environmentId: app.environmentId,
            targetLinkId: app.targetLinkId, domainId: domain.domainId })} />
      )) : null}
      {loading ? <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} /> : null}
      {failure ? <SurfaceStateCard size="line" kind="unavailable" title={t('projects.deployments.domainsErrorTitle')}
        action={{ label: t('common.retry'), onPress: () => load(query.cursor) }} /> : null}
      {!loading && !failure && page?.nextCursor ? (
        <Item title={t('common.next')} disabled={disabled} onPress={() => load(page.nextCursor ?? undefined)} />
      ) : null}
      {!loading && !failure && page?.items.length === 0 && page.nextCursor === null ? (
        <SurfaceStateCard size="line" kind="empty" title={t('deploymentTelemetry.sheet.collectorPublicDomainEmpty')} />
      ) : null}
    </>
  );
}

export function showDeploymentTelemetrySheet(
  input: DeploymentTelemetrySheetInput,
) {
  showDeploymentSheet({
    component: DeploymentTelemetrySheet,
    props: input,
    title: t('deploymentTelemetry.sheet.title', {
      name: input.environmentName,
    }),
    subtitle: t('deploymentTelemetry.sheet.purpose'),
    testID: 'project-deployments.telemetry.sheet',
  });
}

const styles = StyleSheet.create((theme) => ({
  // The snippet stands on the group's row edge, under the switch that turned it on.
  snippet: { gap: theme.space.s8, paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s12 },
  snippetTitle: { color: theme.colors.text.secondary },
}));
