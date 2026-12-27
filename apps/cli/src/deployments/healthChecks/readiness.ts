import type { HealthResultProjectionPage } from '@happier-dev/plugins-machine-services/health-results';
import type { DeploymentDomainHeaderV1 } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import type { DeploymentHealthCurrentResultV1, ProjectReadinessFactOutcomeV1 } from '@happier-dev/protocol';
import type { SavedHealthCheckSourceRead } from './readSavedHealthCheckSource';
import { PROJECT_READINESS_HEALTH_CHECKS_OBSERVED_REASON_V1 } from '@happier-dev/protocol/projects/readinessV1';
import type { HealthCheckResultV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { isWorkflowTriggerHealthSourceMemberV1, type WorkflowTriggerHomeHealthCheckV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

type ReadinessSource = Exclude<SavedHealthCheckSourceRead, { kind: 'available' }>
  | Pick<Extract<SavedHealthCheckSourceRead, { kind: 'available' }>, 'kind' | 'revision' | 'enabled' | 'source'>;

export type HealthCheckReadinessInput = Readonly<{
  source: ReadinessSource;
  observerMachineId: string | null;
  observerOnline: boolean | null;
  domains: readonly Pick<DeploymentDomainHeaderV1, 'id' | 'revision' | 'targetLinkId'>[];
  current?: DeploymentHealthCurrentResultV1;
  homeChecks?: readonly WorkflowTriggerHomeHealthCheckV1[];
  observeHealthChecks?: boolean;
  observation?: SavedHealthCheckObservation;
}>;

export type SavedHealthCheckObservation = Readonly<{ kind: 'unavailable'; reason: string }>
  | Readonly<{ kind: 'available'; checks: readonly Readonly<{ checkId: string; status: HealthCheckResultV1['status'] }>[] }>;

export function readSavedEnvironmentHealthCheckObservation(
  source: Extract<SavedHealthCheckSourceRead, { kind: 'available' }>,
  retained: HealthResultProjectionPage['items'][number] | undefined,
): SavedHealthCheckObservation {
  const subject = source.source.subject;
  const pinned = retained?.source;
  // The parsed checkpoint uses null-prototype records. Match the exact subject by its fields.
  const matches = retained && (!pinned || (pinned.sourceInstanceId === source.sourceInstanceId
    && pinned.subject.kind === 'environment' && subject.kind === 'environment'
    && pinned.subject.environmentId === subject.environmentId))
    && retained.projection.members.some(member => isWorkflowTriggerHealthSourceMemberV1(source, member));
  return matches ? { kind: 'available', checks: retained.projection.checks.map(({ checkId, result }) => ({ checkId, status: result.status })) }
    : { kind: 'unavailable', reason: 'health_check_observation_unavailable' };
}

/** The saved-check owner projects configured coverage; Project integrations only compose its outcome. */
export function readHealthCheckReadiness(input: HealthCheckReadinessInput): ProjectReadinessFactOutcomeV1 {
  const source = input.source;
  if (source.kind === 'unavailable') return { status: 'unavailable', reason: source.code };
  const homeChecks = input.homeChecks?.filter(check => check.enabled) ?? [];
  const homeStatuses = () => homeChecks.map(check => check.result?.status);
  if (source.kind === 'unconfigured' || (homeChecks.length > 0 && (!source.enabled || source.source.checks.length === 0))) {
    if (homeChecks.length === 0) return { status: 'actionNeeded', reason:
      input.homeChecks?.length ? 'health_checks_paused' : 'health_checks_required' };
    if (input.domains.length) return { status: 'actionNeeded', reason: 'health_domain_coverage_required' };
    return input.observeHealthChecks ? healthObservationOutcome(homeStatuses()) : { status: 'ready', reason: 'health_checks_configured' };
  }
  const current = input.current?.ok ? input.current.domainHealth : undefined;
  const domains = input.domains.flatMap(domain => {
    const row = current?.find(row => row.domainId === domain.id && row.domainRevision === domain.revision);
    return row ? [{ domainId: row.domainId, domainRevision: row.domainRevision, facts: row.facts }] : [];
  });
  const outcome = (status: ProjectReadinessFactOutcomeV1['status'], reason: string): ProjectReadinessFactOutcomeV1 => ({
    status, reason, healthCoverage: { sourceRevision: source.revision, observerMachineId: input.observerMachineId,
      checkCount: source.source.checks.length, domains },
  });
  if (!source.enabled) return outcome('actionNeeded', 'health_checks_paused');
  if (!source.source.checks.length) return outcome('actionNeeded', 'health_checks_required');
  if (!input.observerMachineId) return outcome('actionNeeded', 'health_observer_required');
  if (input.observerOnline !== true) return outcome('unavailable', input.observerOnline === false
    ? 'health_observer_offline' : 'health_observer_presence_unavailable');
  if (input.domains.some(domain => !source.source.checks.some(check =>
    (check.binding.kind === 'environmentHealth' || check.binding.kind === 'domain')
      && check.binding.domainId === domain.id && check.binding.targetLinkId === domain.targetLinkId))) {
    return outcome('actionNeeded', 'health_domain_coverage_required');
  }
  if (input.domains.some(domain => !domains.some(row => row.domainId === domain.id && row.facts.availability === 'observed'))) {
    return outcome('unavailable', 'health_domain_observation_unavailable');
  }
  if (domains.some(row => row.facts.needsYou)) return outcome('actionNeeded', 'health_domain_needs_attention');
  const { observation } = input;
  if (!observation) return outcome('ready', 'health_checks_configured');
  if (observation.kind === 'unavailable') return outcome('unavailable', observation.reason);
  const statuses = new Map(observation.checks.map(({ checkId, status }) => [checkId, status]));
  const observed = healthObservationOutcome([...homeStatuses(), ...source.source.checks.map(({ checkId }) => statuses.get(checkId))]);
  return outcome(observed.status, observed.reason);
}

function healthObservationOutcome(statuses: readonly (HealthCheckResultV1['status'] | undefined)[]):
  Readonly<{ status: ProjectReadinessFactOutcomeV1['status']; reason: string }> {
  if (statuses.some(status => status === 'down' || status === 'degraded')) return { status: 'actionNeeded', reason: 'health_check_failed' };
  if (statuses.some(status => status !== 'up')) return { status: 'unavailable', reason: 'health_check_observation_unavailable' };
  return { status: 'ready', reason: PROJECT_READINESS_HEALTH_CHECKS_OBSERVED_REASON_V1 };
}

export type HealthAlertDestinationAvailability =
  | Readonly<{ kind: 'ready' }>
  | Readonly<{ kind: 'unavailable'; reason: string }>;

export type HealthAlertReadinessCoreInput = Readonly<{
  source: ReadinessSource;
  controllerMachineId: string | null;
  controllerOnline: boolean | null;
  observerMachineId: string | null;
  observerOnline: boolean | null;
}>;

export type HealthAlertReadinessInput = HealthAlertReadinessCoreInput & Readonly<{
  /** Provider-owned inspection results in the saved channel order. */
  destinations: readonly HealthAlertDestinationAvailability[];
}>;

type SavedHealthAlertChannel = NonNullable<Extract<ReadinessSource, { kind: 'available' }>['source']['alerts']>['channels'][number];

function evaluateHealthAlertCore(input: HealthAlertReadinessCoreInput):
  | Readonly<{ settled: ProjectReadinessFactOutcomeV1 }>
  | Readonly<{
      settled: null;
      channels: readonly SavedHealthAlertChannel[];
      outcome: (status: ProjectReadinessFactOutcomeV1['status'], reason: string) => ProjectReadinessFactOutcomeV1;
    }> {
  const source = input.source;
  if (source.kind === 'unavailable') return { settled: { status: 'unavailable', reason: source.code } };
  if (source.kind === 'unconfigured' || !source.source.alerts) return { settled: { status: 'actionNeeded', reason: 'health_alerts_required' } };
  const { controllerMachineId } = input;
  if (!controllerMachineId) return { settled: { status: 'unavailable', reason: 'health_alert_controller_presence_unavailable' } };
  const alerts = source.source.alerts;
  const outcome = (status: ProjectReadinessFactOutcomeV1['status'], reason: string): ProjectReadinessFactOutcomeV1 => ({
    status, reason, alertWiring: { sourceRevision: source.revision, observerMachineId: input.observerMachineId,
      controllerMachineId, channelIds: alerts.channels.map(channel => channel.channelId), phases: alerts.phases },
  });
  if (!source.enabled) return { settled: outcome('actionNeeded', 'health_alerts_paused') };
  if (!alerts.channels.length) return { settled: outcome('actionNeeded', 'health_alerts_off') };
  if (!alerts.phases.includes('open') || !alerts.phases.includes('recovered')) {
    return { settled: outcome('actionNeeded', 'health_alert_phases_required') };
  }
  if (!input.observerMachineId) return { settled: outcome('actionNeeded', 'health_observer_required') };
  if (input.observerOnline !== true) return { settled: outcome('unavailable', input.observerOnline === false
    ? 'health_observer_offline' : 'health_observer_presence_unavailable') };
  if (input.controllerOnline !== true) return { settled: outcome('unavailable', input.controllerOnline === false
    ? 'health_alert_controller_offline' : 'health_alert_controller_presence_unavailable') };
  return { settled: null, channels: alerts.channels, outcome };
}

function finalizeHealthAlertDestinations(
  channels: readonly SavedHealthAlertChannel[],
  destinations: readonly HealthAlertDestinationAvailability[],
  outcome: (status: ProjectReadinessFactOutcomeV1['status'], reason: string) => ProjectReadinessFactOutcomeV1,
): ProjectReadinessFactOutcomeV1 {
  if (destinations.length !== channels.length) return outcome('unavailable', 'health_alert_destination_unavailable');
  const unavailable = destinations.find(destination => destination.kind === 'unavailable');
  if (unavailable?.kind === 'unavailable') return outcome('unavailable', unavailable.reason);
  return outcome('ready', 'health_alerts_configured');
}

/** Source/assignment/presence composition only; providers alone decide destination availability. */
export function readHealthAlertReadiness(input: HealthAlertReadinessInput): ProjectReadinessFactOutcomeV1 {
  const core = evaluateHealthAlertCore(input);
  if (core.settled) return core.settled;
  return finalizeHealthAlertDestinations(core.channels, input.destinations, core.outcome);
}

/** Single-call alert readiness owner that resolves provider destinations lazily only after source/presence gates pass. */
export async function resolveHealthAlertReadiness(
  input: HealthAlertReadinessCoreInput & Readonly<{
    resolveDestinations: (
      channels: readonly SavedHealthAlertChannel[],
    ) => Promise<Readonly<{ ok: true; destinations: readonly HealthAlertDestinationAvailability[] }> | Readonly<{ ok: false; errorCode: string }>>;
  }>,
): Promise<ProjectReadinessFactOutcomeV1> {
  const core = evaluateHealthAlertCore(input);
  if (core.settled) return core.settled;
  const resolved = await input.resolveDestinations(core.channels);
  if (!resolved.ok) return { status: 'unavailable', reason: resolved.errorCode };
  return finalizeHealthAlertDestinations(core.channels, resolved.destinations, core.outcome);
}
