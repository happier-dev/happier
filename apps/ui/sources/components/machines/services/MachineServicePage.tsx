import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { MachineServiceRowV1 } from '@happier-dev/protocol';

import { InvestigationAgentActionButtons, type InvestigationAgentActionButtonModel } from '@/components/inbox/detail/InvestigationAgentActionButtons';
import { defaultInvestigateAction } from '@/components/inbox/detail/healthNoticeInvestigation';
import { InvestigationOutcomeBanner } from '@/components/inbox/detail/InvestigationOutcomeBanner';
import { useInvestigateFailure } from '@/hooks/inbox/useInvestigateFailure';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { useMachineDisplayNamesById, useServerScopedMachine } from '@/sync/store/hooks';
import { useMachinePortEntry } from '@/components/machines/localServices/MachinePortActions';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { MachineTabSubHead } from '@/components/machines/page/MachineTabSubHead';
import { DeploymentServiceCopies, DeploymentServiceCopiesScope } from '@/components/projects/deployments/DeploymentServiceCopies';
import { useDeploymentProjectRoute } from '@/components/projects/deployments/useDeploymentProject';
import { useDeploymentEnvironment } from '@/components/projects/deployments/useDeploymentReads';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { deploymentEnvironmentRoute } from '@/components/projects/deployments/deploymentNavigation';
import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { FieldLayout, FieldValue } from '@/components/ui/lists/FieldRow';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SubjectTriggersSection } from '@/components/workflows/triggers/SubjectTriggersSection';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { describeActionExecutionPrerequisite, presentActionExecutionFailure, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { MachineServicesReadError } from './useMachineServices';

import { MachineServiceLogs } from './MachineServiceLogs';
import { MachineServiceUsageHistory } from './MachineServiceUsageHistory';
import { MachineServiceControlOutcomeNotice } from './MachineServiceControlOutcomeNotice';
import { showServiceCommandSheet } from './command/ServiceCommandSheet';
import { canAdoptMachineService } from './adoption/machineServiceAdoptionPresentation';
import { showMachineServiceAdoption } from './adoption/MachineServiceAdoptionSheet';
import {
  machineServiceControls,
  machineServiceDisplayName,
  machineServiceConfigurationRows,
  machineServiceDeclaredFacts,
  machineServiceGroupEnvironmentId,
  machineServiceGroupOf,
  machineServiceHealthQualifier,
  isMachineServiceListener,
  machineServiceIcon,
  machineServiceIdentityLine,
  machineServiceStateLabel,
  machineServiceStateTone,
  machineServiceRunFacts,
  machineServiceExpectedStop,
  machineServiceReadFreshness,
  isMachineServiceRestart,
} from './machineServicesPresentation';
import {
  useMachineServiceControl,
  useMachineServiceDetail,
  type MachineServiceDetailFacts,
} from './useMachineServiceDetail';
import { useMachineServiceEnvironments, useMachineServiceSourceName } from './useMachineServiceEnvironments';
import { useMachineServiceActions } from './useMachineServiceActions';

function MachineDeploymentServiceCopies(props: Readonly<{
  serverId: string; projectSourceId: string; environmentId: string; machineId: string;
  offline: boolean; service: MachineServiceRowV1; active: boolean;
}>) {
  const { serverId, projectSourceId, environmentId, active } = props;
  const demand = React.useMemo(() => ({ mounted: true, visible: active, focused: active }), [active]);
  const project = useDeploymentProjectRoute(serverId, projectSourceId, demand);
  const read = useDeploymentEnvironment(project.controller, environmentId, project.demand);
  const detail = read.snapshot.value;
  const runtime = detail?.runtimeTargetLink;
  const router = useRouter();
  const machineNames = useMachineDisplayNamesById(runtime?.machines ?? NO_IDS);
  const approval = useActionApprovalContinuation({
    scopeKey: JSON.stringify([serverId, project.scope?.accountId, environmentId, props.service.serviceId]),
    serverId,
    onExecuted: () => { void read.refresh(); },
  });
  const service = props.service.deployment?.service.composeService;
  if (!project.actions || !project.scope || !detail?.content || !detail.environment.capabilities.manage || !service
    || runtime?.targetKind !== 'ownServer' || !runtime.activeDeploymentId) return null;
  return <BareSectionContent>
    <DeploymentServiceCopiesScope environment={detail.environment} definition={detail.content.definition} dataServices={detail.content.template?.data}
      serverId={serverId} accountId={project.scope.accountId} active={active} refresh={read.refresh}
      machines={runtime.members.filter(member => member.state === 'active').map(member => ({
        id: member.machineId, name: machineNames[member.machineId] ?? t('projects.deployments.aMachine'),
      }))}
      local={{ machineId: props.machineId, rows: [props.service], offline: props.offline }}
      apply={project.actions.setServiceCopies} requestApproval={registration => {
        approval.requestApproval(registration);
        router.pushRetainingCurrent(buildApprovalHref(registration.artifactId, serverId));
      }}>
      <DeploymentServiceCopies service={service} />
    </DeploymentServiceCopiesScope>
  </BareSectionContent>;
}

const SERVICE_AGENT_ACTIONS = { agentActions: 'withDefault' } as const;

/**
 * One service on a Machine (lab `machine/services/detail`), pushed inside the Services tab like Storage's and Guard's
 * pages: its name and who keeps it, its state in one sentence, then its logs, which are the page's reason to exist.
 */
export function MachineServicePage(
  props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    serviceId: string;
    /** The admitted row; null while the list is read, or when it no longer lists this service. */
    service: MachineServiceRowV1 | null;
    /** Whether the list answered: only a list that answered without this service says it is gone. */
    list: 'reading' | 'listed' | 'failed';
    listError?: MachineServicesReadError | null;
    /** The Machine's presence: while it isn't answering the page is what it last reported, and offers no control. */
    online: boolean | null;
    readAt: number | null;
    snapshotOnly?: boolean;
    refreshing: boolean;
    onRetry: () => void;
    active: boolean;
    onBack: () => void;
  }>,
) {
  const { service, machineName } = props;
  const freshness = machineServiceReadFreshness({ online: props.online, error: props.listError,
    snapshotOnly: props.snapshotOnly, offlineReason: t('machineServices.staleService', { machine: machineName }) });
  const back = {
    label: t('machineServices.back'),
    onPress: props.onBack,
    testID: 'machine-service-back',
  };
  if (!service) {
    return (
      <View testID="machine-service-page">
        <MachineTabSubHead title={null} back={back} />
        <ListPresentationProvider value="page" pageInsets="contained">
          {props.list === 'listed' ? (
            <SurfaceStateCard
              testID="machine-service-gone"
              kind="unavailable"
              title={t('machineServices.gone.title', { machine: machineName })}
              reason={t('machineServices.gone.body')}
              action={{ label: t('machineServices.back'), onPress: props.onBack }}
            />
          ) : props.list === 'failed' ? (
            <SurfaceStateCard
              testID="machine-service-error"
              kind="error"
              title={t('machineServices.error.title')}
              reason={resolveActionExecutionErrorMessage(props.listError, t('common.requestFailed'), { safeToRetry: true, closedCodesOnly: true })}
              diagnosticCode={props.listError?.code}
              action={describeActionExecutionPrerequisite(props.listError?.code) ? undefined
                : { label: t('common.retry'), onPress: props.onRetry }}
            />
          ) : (
            <SurfaceStateCard testID="machine-service-loading" kind="loading" title={t('machineServices.loading')} />
          )}
        </ListPresentationProvider>
      </View>
    );
  }
  return (
    <MachineServicePresent
      serverId={props.serverId}
      machineId={props.machineId}
      machineName={machineName}
      service={service}
      active={props.active}
      back={back}
      offline={props.online === false}
      stale={freshness ? (
        <SurfaceFreshnessLine
          testID={freshness.tone === 'neutral' ? 'machine-service-snapshot' : 'machine-service-stale'}
          asOf={props.readAt}
          tone={freshness.tone}
          reason={freshness.reason}
          busy={props.refreshing}
          action={freshness.retryable ? { label: t('common.retry'), onPress: props.onRetry } : undefined}
        />
      ) : null}
    />
  );
}

/**
 * The service itself (lab `services/detail`): its mark and name, what it is and who keeps it on one quiet line, its
 * one visible control (Restart; Stop and Start in ⋯), its facts, then its logs. Healthy reads as a plain fact.
 */
function MachineServicePresent(props: Readonly<{
  serverId: string;
  machineId: string;
  machineName: string;
  service: MachineServiceRowV1;
  active: boolean;
  back: Readonly<{ label: string; onPress: () => void; testID: string }>;
  offline: boolean;
  stale: React.ReactNode;
}>) {
  const { theme } = useUnistyles();
  const { service, machineName } = props;
  const serviceName = machineServiceDisplayName(service);
  const group = machineServiceGroupOf(service);
  const environmentId = machineServiceGroupEnvironmentId(group);
  const environmentIds = React.useMemo(() => environmentId ? [environmentId] : NO_IDS, [environmentId]);
  const environments = useMachineServiceEnvironments({ serverId: props.serverId, environmentIds, active: props.active });
  const header = environments.headers.get(environmentId ?? '') ?? null;
  const sourceName = useMachineServiceSourceName(props.serverId, header?.projectSourceId ?? null, props.active);
  // The kind leads, named as the Services list names the service's group ("Infrastructure", "Watched"), or the
  // Environment that keeps a deployed one ("shop · Production"); then what it is ("systemd · caddy.service").
  const keeper = environmentId === null
    ? t(`machineServices.groups.${group as Exclude<typeof group, `environment:${string}`>}`)
    : header ? (sourceName ? `${sourceName} · ${header.title}` : header.title)
      : environments.settled ? t('machineServices.groups.environmentUnavailable') : t('machineServices.groups.deployed');
  const identity = machineServiceIdentityLine(service, header?.railpack);
  const meta = [keeper, identity].filter(Boolean).join(' · ');
  const { facts: detail, measuring, measure } = useMachineServiceDetail({ serverId: props.serverId, machineId: props.machineId,
    serviceId: service.serviceId, generation: service.generation, active: props.active });
  const usage = React.useMemo(() => usageFacts(detail), [detail]);
  const historyReplicas = React.useMemo(() => {
    const samples = detail?.accounting?.kind === 'sample' ? detail.accounting.samples : [];
    if (samples.length < 2) return [];
    const numbered = samples.flatMap(sample => sample.replica === undefined ? [] : [sample.replica]);
    return numbered.filter(number => numbered.indexOf(number) === numbered.lastIndexOf(number)).sort((a, b) => a - b);
  }, [detail]);
  // Configuration (pfc-redesign dCtr): what the Machine reports this service was started with; absent until it does.
  const configurationSource = detail?.runtimeFacts?.configuration ?? null;
  const configurationDetails = detail?.runtimeFacts?.configurationDetails;
  // Wider than a phone, the configuration's labels share one column beside their values (the approval Details rule).
  const fieldColumns = useViewportClass() !== 'compact';
  const configuration = React.useMemo(() => configurationSource
    ? machineServiceConfigurationRows(configurationSource, configurationDetails) : null, [configurationSource, configurationDetails]);
  // The service's Environment, by the address its admitted header names (the Services list's Open environment).
  const router = useRouter();
  const openEnvironment = React.useMemo(() => environmentId && header ? () => router.push(deploymentEnvironmentRoute({
    serverId: props.serverId, projectSourceId: header.projectSourceId, environmentId })) : null,
  [environmentId, header, props.serverId, router]);
  const control = useMachineServiceControl({ serverId: props.serverId, machineId: props.machineId, service });
  const offered = machineServiceControls(service);
  // One visible control (lab `services/detail`): Restart, or Start when the service is down; the rest sit in ⋯.
  // A Machine that isn't answering can't act on its services, and it lets only Manage control them.
  const canManage = useServerScopedMachine(props.serverId, props.machineId, canManageMachine);
  const controllable = canManage && !props.offline;
  const visible = !controllable ? null : offered.restart ? 'restart' as const : offered.start ? 'start' as const : null;
  const menuStart = controllable && offered.start && visible !== 'start';
  const menuStop = controllable && offered.stop;
  const serviceActions = useMachineServiceActions({ serverId: props.serverId, machineId: props.machineId,
    machineName, service, offline: props.offline, active: props.active });
  const serviceActionsDisabled = control.pending !== null || serviceActions.pending;
  const addCheck = serviceActions.addCheck;
  const onAddCheck = addCheck ? () => fireAndForget(addCheck(), { tag: 'MachineServices.addCheck' }) : null;
  // Run a command (P30 §463) reaches the service's own container at the generation the page shows; a watched
  // Compose project with several members asks which one.
  const generation = service.generation;
  const runCommand = !serviceActions.command || generation === null ? null : () => showServiceCommandSheet({
    serverId: props.serverId, machineId: props.machineId, machineName, serviceName,
    place: header ? keeper : null, target: { kind: 'current', serviceId: service.serviceId, expectedGeneration: generation },
    ...(serviceActions.members.length > 0 ? { services: serviceActions.members } : {}) });
  const expectedStop = machineServiceExpectedStop(service);
  const facts = React.useMemo(() => serviceFacts(service, detail, expectedStop), [service, detail, expectedStop]);
  // A process start proves running since; only a health transition proves healthy since.
  const healthSince = service.health?.since;
  const runningSince = service.state === 'running' || service.state === 'healthy' ? service.accounting?.startedAtMs : undefined;
  const sinceMs = healthSince ?? runningSince;
  const since = sinceMs === undefined ? null : t('machineServices.healthSince', {
    state: t(`machineServices.state.${healthSince === undefined ? 'running' : service.state}`),
    since: formatWithCachedDateTimeFormatter(sinceMs, undefined, SINCE_FORMAT),
  });
  // A deployed service has no private preview: it opens at the address its Environment page shows.
  const portOpen = useServicePortOpen(props.offline || service.environmentId ? null : service.port ?? null);
  // A watched Compose project leads with adopting it (lab `services/adopt`); a Machine that isn't answering can't capture it.
  const adoptable = canAdoptMachineService(service);
  const adopt = adoptable && controllable;
  const triggerSubject = React.useMemo(() => ({ kind: 'service' as const, machineId: props.machineId, serviceId: service.serviceId }),
    [props.machineId, service.serviceId]);
  const investigateSubject = React.useMemo(() => props.active && !expectedStop && service.identity
    && (service.state === 'unhealthy' || service.state === 'failed') ? {
      kind: 'service' as const,
      target: { kind: 'host' as const, page: 'machine_service' as const,
        machine: { serverId: props.serverId, machineId: props.machineId }, service: service.identity },
    } : null, [props.active, props.serverId, props.machineId, expectedStop, service.identity, service.state]);
  const investigationOptions = React.useMemo(() => ({ ...SERVICE_AGENT_ACTIONS,
    externalActionTarget: { kind: 'machine' as const, machineId: props.machineId },
  }), [props.machineId]);
  const investigation = useInvestigateFailure(investigateSubject, investigationOptions);
  const fallbackInvestigate: readonly InvestigationAgentActionButtonModel[] = [defaultInvestigateAction()];
  return (
    <View testID="machine-service-page">
      <MachineTabSubHead
        testID="machine-service-head"
        title={serviceName}
        mark={<Icon name={machineServiceIcon(service)} size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
        back={props.back}
        description={meta || null}
        // ⋯ is the head's own action on the name's line; the visible controls follow in one row beneath.
        actions={menuStop || menuStart || runCommand || serviceActions.shell || onAddCheck || serviceActions.addCheckRefusal || serviceActions.unwatch ? (
          <ServiceMoreMenu
            serviceName={serviceName}
            stop={menuStop}
            start={menuStart}
            onRunCommand={runCommand}
            onOpenShell={serviceActions.shell}
            shellMembers={serviceActions.members}
            onAddCheck={onAddCheck}
            addCheckRefusal={serviceActions.addCheckRefusal}
            onUnwatch={serviceActions.unwatch}
            disabled={serviceActionsDisabled}
            onRun={control.run}
          />
        ) : null}
      >
        {investigateSubject || visible || portOpen || adopt ? (
          <View style={styles.controls} testID="machine-service-controls">
            {investigateSubject ? <InvestigationAgentActionButtons
              actions={investigation.actions ?? fallbackInvestigate}
              pending={investigation.pending}
              compact={false}
              onLaunch={(mode, actionId) => { void investigation.launch(mode, actionId); }}
            /> : null}
            {adopt ? (
              <RoundButton
                testID="machine-service-adopt"
                size="small"
                title={t('machineServices.adopt.action')}
                onPress={() => showMachineServiceAdoption({ serverId: props.serverId, machineId: props.machineId,
                  machineName, service })}
              />
            ) : null}
            {portOpen ? (
              <RoundButton
                testID="machine-service-open"
                size="small"
                display="secondary"
                title={portOpen.retry ? t('common.retry') : t('machineServices.control.open')}
                accessibilityLabel={portOpen.retry ? t('common.retry') : t('machineServices.control.openLabel', { service: serviceName })}
                leading={portOpen.retry ? undefined : <Icon name="arrow-square-out" size={14} color={theme.colors.text.primary} />}
                loading={portOpen.reading}
                disabled={portOpen.reading || (portOpen.reason !== null && !portOpen.retry)}
                onPress={portOpen.retry ?? portOpen.onOpen}
              />
            ) : null}
            {visible ? <RoundButton
              testID={`machine-service-${visible}`}
              size="small"
              display="secondary"
              title={t(`machineServices.control.${visible}`)}
              accessibilityLabel={`${t(`machineServices.control.${visible}`)} ${serviceName}`}
              leading={<Icon name={visible === 'restart' ? 'arrow-clockwise' : 'play'} size={14} color={theme.colors.text.primary} />}
              loading={control.pending === visible}
              disabled={control.pending !== null}
              onPress={() => control.run(visible)}
            /> : null}
          </View>
        ) : null}
      </MachineTabSubHead>
      <ItemGroup surface="none" header="none" testID="machine-service-state">
        {props.stale}
        {investigateSubject && investigation.showOutcome && investigation.outcome ? <InvestigationOutcomeBanner
          outcome={investigation.outcome} serverId={props.serverId} testID="machine-service-investigate"
          onChoosePlacement={investigation.investigateWithPlacement} pending={investigation.pending}
        /> : null}
        {serviceActions.outcome ? <SurfaceStateCard
          testID="machine-service-unwatch-outcome"
          size="line"
          kind={serviceActions.outcome.kind === 'unwatched' ? 'success' : 'error'}
          title={serviceActions.outcome.kind === 'unwatched' ? t('machineServices.actions.unwatched')
            : serviceActions.outcome.kind === 'conflict' ? t('machineServices.actions.unwatchConflict')
                : presentActionExecutionFailure(serviceActions.outcome.failure ?? { ok: false, errorCode: serviceActions.outcome.code }, undefined, { closedCodesOnly: true }).reason}
          diagnosticDetail={serviceActions.outcome.kind === 'failed'
                ? presentActionExecutionFailure(serviceActions.outcome.failure ?? { ok: false, errorCode: serviceActions.outcome.code }, undefined, { closedCodesOnly: true })
              .technicalDetails.filter(detail => detail.key !== 'code').map(detail => `${detail.label}: ${detail.value}`).join('\n') : undefined}
          diagnosticCode={serviceActions.outcome.kind === 'failed'
            ? serviceActions.outcome.failure?.failureCause?.errorCode ?? serviceActions.outcome.code : undefined}
        /> : null}
        {portOpen?.reason ? (
          <BareSectionContent>
            <Text variant="meta" testID="machine-service-open-reason" style={[styles.outcome, { color: theme.colors.text.secondary }]}>
              {portOpen.reason}
            </Text>
          </BareSectionContent>
        ) : null}
        {adoptable ? (
          <BareSectionContent>
            <Text variant="body" testID="machine-service-watched-note" style={[styles.since, { color: theme.colors.text.secondary }]}>
              {t('machineServices.adopt.watchedNote', { service: serviceName })}
            </Text>
          </BareSectionContent>
        ) : null}
        {since === null ? null : (
          // The page's state line (lab `services/detail`) reads in ink: it is what the service is doing now.
          <BareSectionContent>
            <Text variant="body" testID="machine-service-since" style={[styles.since, { color: theme.colors.text.primary }]}>
              {since}
            </Text>
          </BareSectionContent>
        )}
        {/* The page's words, facts and figures stand on its text edge with the section titles (BareSectionContent). */}
        <BareSectionContent>
          <View style={styles.facts}>
            <FactStrip facts={facts} testID="machine-service-facts" />
          </View>
        </BareSectionContent>
        {control.outcome ? <MachineServiceControlOutcomeNotice outcome={control.outcome}
          service={serviceName} machine={machineName} testID="machine-service-control-outcome" style={styles.outcome} /> : null}
        {/* What the service is doing reads first; its number of copies is set under those facts, apart from the head's actions. */}
        {environmentId && header?.manage && service.deployment ? <MachineDeploymentServiceCopies key={environmentId}
          serverId={props.serverId} projectSourceId={header.projectSourceId} environmentId={environmentId}
          machineId={props.machineId} offline={props.offline} service={service} active={props.active} /> : null}
      </ItemGroup>
      {/* Usage (lab `services/usage`): each replica's usage measured now, then the service's own CPU and memory history
          over the Machine's range. The history reads while this page is presented, with or without a sample. */}
      <ItemGroup title={t('machineServices.usage.title')} surface="none" testID="machine-service-usage">
      {usage && detail ? (
        <BareSectionContent>
          <FactStrip facts={usage} testID="machine-service-usage-facts" />
          {/* One quiet line under the figures (lab `services/usage`): when they were measured, and Measure again. */}
          <View style={styles.measured} testID="machine-service-usage-measured">
            <Icon name="clock" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
            <Text variant="meta" style={{ color: theme.colors.text.secondary }}>
              {measuring ? t('machineServices.usage.measuring') : t('machineServices.usage.measured', {
                time: formatWithCachedDateTimeFormatter(detail.measuredAt, undefined, MEASURED_FORMAT) })}
            </Text>
            <TextLinkButton testID="machine-service-measure" size="meta" tone="strong" disabled={measuring}
              label={t('machineServices.usage.measure')} onPress={measure} />
          </View>
        </BareSectionContent>
      ) : null}
      </ItemGroup>
      {/* The history's own groups follow Usage on the page's section edge. A Machine that isn't answering has no
          history to read; the stale line above already says so. */}
      {props.offline ? null : (
        <MachineServiceUsageHistory serverId={props.serverId} machineId={props.machineId} serviceId={service.serviceId}
          active={props.active} replicas={historyReplicas} />
      )}
      {isMachineServiceListener(service) ? null : <ItemGroup
        title={t('machineServices.logs.title')}
        description={t('machineServices.logs.description', { service: serviceName })}
        surface="none"
      >
        <MachineServiceLogs
          serverId={props.serverId}
          machineId={props.machineId}
          machineName={machineName}
          service={service}
          active={props.active}
          onOpenEnvironment={openEnvironment}
        />
      </ItemGroup>}
      {configuration ? (
        // Configuration (lab dCtr, after Logs): a label beside each reported value, what qualifies it beneath; several values list.
        <ItemGroup title={t('machineServices.configuration.title')}
          description={t('machineServices.configuration.description')} testID="machine-service-configuration">
          {configuration.map((row) => (
            // The shared field anatomy (approval Details): label column, the value in the code face when it is a
            // literal, what qualifies it right beneath; a phone sets the label above.
            <Item key={row.key} testID={`machine-service-configuration.${row.key}`} mode="info" showChevron={false}
              title={<FieldLayout label={row.label} columns={fieldColumns}>
                {row.entries.map((entry) => <FieldValue key={`${entry.value}:${entry.note ?? ''}`} value={entry.value}
                  note={entry.note} code={entry.literal === true} />)}
              </FieldLayout>} />
          ))}
        </ItemGroup>
      ) : null}
      {/* What starts here by itself (OPS-AUTOMATIONS-1102 D2): triggers on this service's Machine, set up from here. */}
      <SubjectTriggersSection subject={triggerSubject} subjectName={serviceName} serverId={props.serverId}
        onAddCheck={onAddCheck} addCheckRefusal={serviceActions.addCheckRefusal} addCheckDisabled={serviceActionsDisabled} />
    </View>
  );
}

/**
 * Open for a service that listens on a port (PAR-4): the shared port owner's Local services offer, the same one the
 * Processes port menu uses. Local services discovery is deferred until the user presses Open (never demanded eagerly
 * on service detail mount); once rows are available, an unlisted port hides the button and an unavailable route shows
 * the owner's reason.
 */
function useServicePortOpen(port: number | null) {
  const entry = useMachinePortEntry({ port: port ?? 0 }, port !== null);
  const [pendingPort, setPendingPort] = React.useState<number | null>(null);
  const actions = port === null ? null : entry.actions;
  const rowsLoaded = Boolean(entry.services?.rows);
  const failure = entry.services?.discoveryFailure ?? null;

  React.useEffect(() => {
    if (pendingPort === null || (pendingPort === port && !failure && !rowsLoaded)) return;
    setPendingPort(null);
    if (pendingPort === port && !failure && entry.open) {
      fireAndForget(entry.open(), { tag: 'MachineServices.portOpen' });
    }
  }, [entry.open, failure, pendingPort, port, rowsLoaded]);

  const onOpen = React.useCallback(() => {
    if (!actions || port === null) return;
    if (entry.open) {
      fireAndForget(entry.open(), { tag: 'MachineServices.portOpen' });
      return;
    }
    setPendingPort(port);
    actions.demand();
  }, [actions, entry.open, port]);
  const retryRead = failure?.retry;
  const retry = React.useCallback(() => {
    if (retryRead) fireAndForget(retryRead(), { tag: 'MachineServices.portDiscovery' });
  }, [retryRead]);

  if (port === null || !actions) return null;
  if (failure) return { reading: false, onOpen, reason: failure.reason, retry: retryRead ? retry : undefined };
  if (rowsLoaded && !entry.open) return null;
  return { reading: pendingPort === port && !rowsLoaded, onOpen, reason: entry.offered?.openUnavailableReason ?? null };
}

/** Stop and Start live in ⋯ beside Restart (lab `services/detail`): only the ones the service supports now. */
function ServiceMoreMenu(props: Readonly<{
  serviceName: string; stop: boolean; start: boolean; disabled: boolean;
  onRun: (operation: 'stop' | 'start') => void;
  /** Run a command…, for a deployed service; null where the service has no container of its own to run in. */
  onRunCommand: (() => void) | null;
  /** Opens the shell; with several Compose members, in the one the person picks from the row's submenu. */
  onOpenShell: ((member?: string) => void) | null;
  shellMembers: readonly string[];
  onAddCheck: (() => void) | null;
  addCheckRefusal: string | null;
  onUnwatch: (() => Promise<void>) | null;
}>) {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  const items = React.useMemo((): readonly DropdownMenuItem[] => [
    ...(props.onRunCommand ? [{ id: 'command', testID: 'machine-service-command', title: t('machineServices.control.runCommand'),
      subtitle: t('machineServices.control.runCommandDetail'),
      icon: <Icon name="terminal" size={16} color={theme.colors.text.secondary} /> }] : []),
    ...(props.onOpenShell ? [{ id: 'shell', testID: 'machine-service-shell', title: t('machineServices.actions.shell'),
      icon: <Icon name="terminal" size={16} color={theme.colors.text.secondary} />,
      ...(props.shellMembers.length > 0 ? { submenu: {
        items: props.shellMembers.map(member => ({ id: `shell:${member}`, testID: `machine-service-shell:${member}`, title: member })),
      } } : {}) }] : []),
    ...(props.start ? [{ id: 'start', testID: 'machine-service-start', title: t('machineServices.control.start'),
      icon: <Icon name="play" size={16} color={theme.colors.text.secondary} /> }] : []),
    ...(props.onAddCheck || props.addCheckRefusal ? [{
      id: 'add-check', testID: 'machine-service-add-check', title: t('projects.deployments.settingsSections.addCheck'),
      ...(props.addCheckRefusal ? { disabled: true, subtitle: props.addCheckRefusal } : {}),
      icon: <Icon name="pulse" size={16} color={theme.colors.text.secondary} />,
    }] : []),
    // Unwatching only stops Happier following the service; it keeps running, so it reads as "stop looking".
    ...(props.onUnwatch ? [{ id: 'unwatch', testID: 'machine-service-unwatch', title: t('machineServices.actions.unwatch'),
      icon: <Icon name="eye-slash" size={16} color={theme.colors.text.secondary} /> }] : []),
    // Stop interrupts what the service serves: the one destructive item, last and set apart.
    ...(props.stop ? [{ id: 'stop', testID: 'machine-service-stop', title: t('machineServices.control.stop'),
      category: 'stop', destructive: true,
      icon: <Icon name="stop" size={16} color={theme.colors.state.danger.foreground} /> }] : []),
  ], [props.onRunCommand, props.onOpenShell, props.shellMembers, props.onAddCheck, props.addCheckRefusal, props.onUnwatch, props.start, props.stop,
    theme.colors.text.secondary, theme.colors.state.danger.foreground]);
  return (
    <DropdownMenu
      open={open}
      onOpenChange={setOpen}
      items={items}
      matchTriggerWidth={false}
      placement="bottom"
      separateCategories
      popoverAccessibilityLabel={t('common.more')}
      onSelect={(id) => {
        if (id === 'command') props.onRunCommand?.();
        else if (id === 'shell') props.onOpenShell?.();
        else if (id.startsWith('shell:')) props.onOpenShell?.(id.slice('shell:'.length));
        else if (id === 'add-check' && props.onAddCheck) props.onAddCheck();
        else if (id === 'unwatch' && props.onUnwatch) fireAndForget(props.onUnwatch(), { tag: 'MachineServices.unwatch' });
        else if (id === 'stop' || id === 'start') props.onRun(id);
      }}
      trigger={({ toggle }) => (
        <IconButton
          testID="machine-service-more"
          iconName="dots-three"
          variant="plain"
          disabled={props.disabled}
          accessibilityLabel={`${t('common.more')}: ${props.serviceName}`}
          onPress={toggle}
        />
      )}
    />
  );
}


/**
 * The service's facts (lab `fc-facts`), each only when its producer supplies it: health from the native source,
 * the port, memory from the detail's one accounting sample, and the declared Compose replicas, limits and restart
 * policy. Declared replicas are not an observed count; a missing counter says so instead of reading as zero.
 */
function serviceFacts(service: MachineServiceRowV1, detail: MachineServiceDetailFacts | null,
  expectedStop: ReturnType<typeof machineServiceExpectedStop>): FactStripFact[] {
  // Health is the service's state alone, in its tone; what kind of service it is stays on the identity line.
  // A running service its own health source hasn't verified says so beside Running; it never reads as healthy.
  const qualifier = machineServiceHealthQualifier(service);
  // A stop the person asked for is that stop, in no warning tone (lab `services/states` "Stopped by you").
  const tone = expectedStop ? 'secondary' : qualifier === 'failing' || qualifier === 'degraded' ? 'warning' : machineServiceStateTone(service.state);
  const state = machineServiceStateLabel(service);
  const facts: FactStripFact[] = [{
    key: 'health',
    label: t('machineServices.facts.health'),
    value: qualifier ? `${state} · ${t(`machineServices.health.${qualifier}`)}` : state,
    ...(tone === 'danger' ? { tone: 'danger' as const } : tone === 'warning' ? { tone: 'attention' as const } : {}),
  }];
  if (service.port != null) facts.push({ key: 'port', label: t('machineServices.facts.port'), value: String(service.port) });
  const samples = detail?.accounting?.kind === 'sample' ? detail.accounting.samples : null;
  const run = machineServiceRunFacts(service, Date.now());
  // A sample's memory is in Usage, per replica (lab `services/usage`); without one the row's reported memory says it.
  if (!(samples && samples.length > 0) && run.memoryBytes !== null) {
    facts.push({ key: 'memory', label: t('machineServices.facts.memory'), value: formatMachineBytes(run.memoryBytes, 'memory') });
  }
  const configuration = detail?.runtimeFacts?.configuration ?? null;
  if (configuration) {
    const declared = machineServiceDeclaredFacts(configuration);
    if (declared.replicas !== null) facts.push({ key: 'replicas', label: t('machineServices.facts.replicas'),
      value: t('machineServices.facts.replicasDeclared', { count: String(declared.replicas) }) });
    if (declared.limits !== null) facts.push({ key: 'limits', label: t('machineServices.facts.limits'), value: declared.limits });
    if (declared.restart !== null) facts.push({ key: 'restart', label: t('machineServices.facts.restartPolicy'),
      value: isMachineServiceRestart(declared.restart) ? t(`machineServices.facts.restart.${declared.restart}`) : declared.restart });
  }
  return facts;
}

/**
 * Each replica's usage and container-lifetime counters, in sample order ("4% · 3%", "318 · 296 MB"); a replica whose sample omits a figure
 * says so rather than reading as zero. Null when the detail carries no sample.
 */
function usageFacts(detail: MachineServiceDetailFacts | null): FactStripFact[] | null {
  const samples = detail?.accounting?.kind === 'sample' ? detail.accounting.samples : null;
  if (!samples || samples.length === 0) return null;
  const notReported = t('machineServices.facts.notReported');
  return [
    { key: 'cpu', label: t('machineServices.usage.cpu'),
      value: samples.map((sample) => sample.cpuPercent === null ? notReported : `${Math.round(sample.cpuPercent)}%`).join(' · ') },
    { key: 'memory', label: t('machineServices.facts.memory'),
      value: samples.map((sample) => sample.memoryBytes === null ? notReported
        : formatMachineBytes(sample.memoryBytes, 'memory')).join(' · ') },
    { key: 'networkReceived', label: t('machineServices.usage.networkReceived'),
      value: samples.map((sample) => sample.networkReceivedBytes == null ? notReported
        : formatMachineBytes(sample.networkReceivedBytes, 'memory')).join(' · ') },
    { key: 'networkSent', label: t('machineServices.usage.networkSent'),
      value: samples.map((sample) => sample.networkSentBytes == null ? notReported
        : formatMachineBytes(sample.networkSentBytes, 'memory')).join(' · ') },
    { key: 'restarts', label: t('machineServices.usage.restarts'),
      value: samples.map((sample) => sample.restartCount == null ? notReported : String(sample.restartCount)).join(' · ') },
  ];
}

const NO_IDS: readonly string[] = [];
const MEASURED_FORMAT: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
const SINCE_FORMAT: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };

const styles = StyleSheet.create((theme) => ({
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    marginTop: theme.space.s12,
  },
  facts: {
    marginTop: theme.space.s16,
  },
  measured: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: theme.space.s6,
    marginTop: theme.space.s12,
  },
  since: {
    marginTop: theme.space.s12,
  },
  outcome: {
    marginTop: theme.space.s8,
  },
}));
