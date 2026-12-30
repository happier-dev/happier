import { getCachedNumberFormatter, getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import {
  HealthCheckServiceHttpConfigV1Schema,
  HealthCheckSourceConfigV1Schema,
  StoredHealthCheckSourceConfigV1Schema,
  HealthCheckTcpConfigV1Schema,
  HealthCheckDnsConfigV1Schema,
  type HealthCheckDefinitionV1,
  type HealthCheckSourceConfigV1,
  readHealthCheckHttpTargetV1,
} from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { isLoopbackHostname } from '@happier-dev/protocol/server/urls/loopbackHostname';
import { readHomeMonitorHealthCheckV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readDeploymentDomainAddressV1, type DeploymentDomainContentV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_DOMAIN_REMOVED_REASON_V1, HEALTH_CHECK_KINDS_V1, type HealthCheckKindV1 } from '@happier-dev/protocol/deployments/healthCheckV1';

import type { HealthCheckSubjectV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import {
  TELEMETRY_KEY_FLOW_HEALTH_KIND_V1,
  TelemetryKeyFlowConfigV1Schema,
  type TelemetryKeyFlowConfigV1,
} from '@happier-dev/database-protocol';
import type { TriageFailureSubjectV1 } from '@happier-dev/triage-protocol/v1';
import type { AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { workflowTriggerDisplayNameV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { formatHappierDuration } from '@happier-dev/plugin-ui/presentation';
import { telemetryComparisonReasons } from '@happier-dev/plugins-telemetry/capture-views';

import type { ConfiguredHealthResultsState } from '@/components/store/inventory/configuredHealthResults';
import type { ConfiguredCheckDefinitionFacts } from '@/components/store/inventory/useConfiguredCheckDefinitions';
import type { HealthCheckMonitorPlacementEditSeed, PluginEventAutomationEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import {
  markBundledPluginUiArtifactsConsumerLoaded,
  peekLoadedBundledPluginUiArtifacts,
} from '@/sync/domains/plugins/availability/bundledPluginUiArtifactsLoader';

markBundledPluginUiArtifactsConsumerLoaded();
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { formatUsageCost } from '@/utils/format/usageNumbers';
import { formatDeploymentLiveAddress } from './deploymentLiveAddressFacts';
import { formatServiceCheckMoment } from './formatServiceCheckMoment';

export function checkStaleStateLabel(facts: ServiceCheckListFacts): string {
  const lastObservedAt = facts.recent.bars.at(-1)?.observedAt ?? null;
  return lastObservedAt === null ? t('projects.deployments.monitoring.notChecked') : t('projects.deployments.monitoring.staleState', { time: formatServiceCheckMoment(lastObservedAt) });
}

type Checks = Extract<
  ConfiguredHealthResultsState,
  { kind: 'available' }
>['checks'];
type History = NonNullable<Checks[number]['history']>;

export type ServiceCheckStatus =
  | 'up'
  | 'down'
  | 'degraded'
  | 'unknown'
  | 'notChecked'
  | 'loading';
export type ServiceCheckFacts = Readonly<{
  status: ServiceCheckStatus;
  uptimePercent: number | null;
  checks: Checks;
}>;

const DAY_MS = 86_400_000;
/** UPTIME-HISTORY-1113's product window: today and the preceding 29 UTC calendar days. */
const HISTORY_DAYS = 30;
const WORST: readonly ServiceCheckStatus[] = [
  'down',
  'degraded',
  'unknown',
  'up',
];
const NO_CHECKS: Checks = Object.freeze([]);

/**
 * One saved Check's state as its owner reported it (configured health results): the worst current result across its
 * targets and the lowest 30-day uptime any of them reports. Nothing is recomputed from samples here.
 */
export function readServiceCheckFacts(
  state: ConfiguredHealthResultsState,
  latest?: Pick<Checks[number], 'checkId' | 'result'> | null,
): ServiceCheckFacts {
  if (latest) {
    const checks = state.kind === 'available' ? state.checks : NO_CHECKS;
    const retained = checks.find((check) => check.checkId === latest.checkId);
    if (!retained) {
      state = { kind: 'available', checks: [...checks, latest] };
    } else if (retained.result.observedAt < latest.result.observedAt) {
      const current = {
        ...retained,
        result: latest.result,
        recentResults: [...(retained.recentResults ?? [retained.result]), latest.result],
        ...(latest.result.status !== retained.result.status ? { failingSince: null, failureStreak: undefined } : {}),
      };
      state = { kind: 'available', checks: checks.map((check) => check === retained ? current : check) };
    }
  }
  if (state.kind === 'loading')
    return { status: 'loading', uptimePercent: null, checks: NO_CHECKS };
  if (state.kind === 'neverObserved' || state.kind === 'notLoaded')
    return { status: 'notChecked', uptimePercent: null, checks: NO_CHECKS };
  if (state.kind === 'unavailable')
    return { status: 'unknown', uptimePercent: null, checks: NO_CHECKS };
  const statuses = new Set(state.checks.map((check) => check.result.status));
  const status =
    state.checks.length === 0
      ? 'notChecked'
      : (WORST.find((candidate) => statuses.has(candidate as never)) ??
        'unknown');
  const reported = state.checks.flatMap(
    (check) => check.history?.uptimePercent ?? [],
  );
  return {
    status,
    uptimePercent: reported.length === 0 ? null : Math.min(...reported),
    checks: state.checks,
  };
}

export type ServiceCheckDay = Readonly<{
  dayStartAt: number;
  tone: 'up' | 'down' | 'degraded' | 'unknownOnly' | 'unobserved';
  uptimePercent: number | null;
}>;

/** The 30 UTC days ending today, oldest first. A day without samples is unobserved: it never reads as up or down. */
export function serviceCheckHistoryStrip(
  history: History,
  nowMs: number,
): readonly ServiceCheckDay[] {
  const todayStart = Math.floor(nowMs / DAY_MS) * DAY_MS;
  const byDay = new Map(history.days.map((day) => [day.dayStartAt, day]));
  return Array.from({ length: HISTORY_DAYS }, (_, index) => {
    const dayStartAt = todayStart - (HISTORY_DAYS - 1 - index) * DAY_MS;
    const day = byDay.get(dayStartAt);
    if (!day || day.up + day.down + day.degraded + day.unknown === 0)
      return { dayStartAt, tone: 'unobserved', uptimePercent: null };
    const tone =
      day.down > 0
        ? 'down'
        : day.degraded > 0
          ? 'degraded'
          : day.up > 0
            ? 'up'
            : 'unknownOnly';
    return { dayStartAt, tone, uptimePercent: day.uptimePercent };
  });
}

export type ServiceCheckSettings = Readonly<{
  kind: HealthCheckKindV1 | null;
  /** The URL, or host:port, the check reaches; null for kinds whose target is not an address. */
  address: string | null;
  expectStatus: number | null;
  keyword: string | null;
  /** A Key flow check's saved flow (its routes, window and threshold); null for every other kind. */
  keyFlow: TelemetryKeyFlowConfigV1 | null;
  periodMs: number;
  failuresBeforeAlert: number;
  alertChannels: number;
  sourceCheckCount: number;
  /** The Machine that runs the check; null when results arrive by webhook. */
  observerMachineId: string | null;
  /** The Machine whose service is checked, when the subject is a Machine service. */
  subjectMachineId: string | null;
  label: string;
  /** What Check now runs: the saved subject and the shown check's kind (the saved kind's public Action). */
  run: Readonly<{
    subject: HealthCheckSubjectV1;
    check: Readonly<{ checkId: string; kind: Readonly<{ pluginId: string; localId: string }> }>;
  }>;
}>;

/** The observer placement a Health Automations section needs to read its event starts and offer Link workflow. */
export function serviceCheckAutomationExecutionContext(settings: ServiceCheckSettings | null): Readonly<{
  machineId: string;
  directory: '~';
}> | undefined {
  return settings?.observerMachineId ? { machineId: settings.observerMachineId, directory: '~' } : undefined;
}

type ServiceCheckTitleTarget =
  | Readonly<{ kind: 'host' | 'service'; label: string }>
  | Readonly<{ kind: 'environment'; id: string }>;

export type ServiceCheckDefinitionFacts = Readonly<{
  checkId: string;
  customName?: string | null;
  name: string | null;
  targetLabel: string | null;
  titleTarget: ServiceCheckTitleTarget | null;
  /** How often it runs; null where its watcher does not disclose it (a colleague's check). */
  periodMs: number | null;
  domainId: string | null;
  address: string | null;
  expectStatus: number | null;
  keyword: string | null;
  /** A Key flow check's saved flow; its trend is read from the collector that runs it (D33). */
  keyFlow: TelemetryKeyFlowConfigV1 | null;
}>;
export type ServiceCheckDefinitionReadOptions = Readonly<{
  kindName?: (kind: HealthCheckDefinitionV1['kind']) => string | null;
  domains?: readonly Readonly<{
    domain: Readonly<{ id: string; environmentId: string; targetLinkId: string }>;
    content: DeploymentDomainContentV1;
  }>[];
}>;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const storedHealthSource = StoredHealthCheckSourceConfigV1Schema;
const storedHttpConfig = createStoredReadSchema(HealthCheckServiceHttpConfigV1Schema);
const storedTcpConfig = createStoredReadSchema(HealthCheckTcpConfigV1Schema);
const storedDnsConfig = createStoredReadSchema(HealthCheckDnsConfigV1Schema);

/** What a Key flow checks, in its own words: its routes ("POST /checkout, GET /api/cart"), else its metric. */
function keyFlowTargetLabel(config: TelemetryKeyFlowConfigV1): string | null {
  const measure = config.measure;
  return measure.kind === 'route' ? measure.routes.map((route) => `${route.method} ${route.route}`).join(', ')
    : measure.kind === 'runtime' ? measure.metricName : null;
}

/** Saved definition facts are independent of results. Domain targets come from the current Domain projection. */
export function readServiceCheckDefinitions(
  saved: Readonly<{ sourceConfig: unknown }>,
  options: ServiceCheckDefinitionReadOptions = {},
): readonly ServiceCheckDefinitionFacts[] | null {
  const parsed = storedHealthSource.safeParse(saved.sourceConfig);
  if (!parsed.success) return null;
  return parsed.data.checks.map(check => projectServiceCheckDefinition(parsed.data, check, options));
}

type HomeCheckSeed = Extract<HealthCheckMonitorPlacementEditSeed, { placement: 'home' }>;

export function projectHomeServiceCheckDefinition(seed: HomeCheckSeed): ServiceCheckDefinitionFacts {
  return projectServiceCheckDefinition(null, readHomeMonitorHealthCheckV1(seed.definition, seed.triggerId));
}

function bundledCheckKindTitle(kind: Readonly<{ pluginId: string; localId: string }>): string | null {
  return peekLoadedBundledPluginUiArtifacts()?.BUNDLED_PLUGIN_UI_APP_DECLARATIONS?.find(plugin => plugin.pluginId === kind.pluginId)
    ?.healthCheckKindTitles?.find(candidate => candidate.id === kind.localId)?.title ?? null;
}

/**
 * A colleague's check on a shared Environment, as far as its watcher discloses it: its name and kind. What it opens,
 * expects and how often it runs stay with the person who set it up, so it is named by the Environment it watches.
 */
export function projectSharedServiceCheckDefinition(
  check: Readonly<{ checkId: string; name?: string; kind: Readonly<{ pluginId: string; localId: string }> }>,
  environmentId: string,
): ServiceCheckDefinitionFacts {
  return { checkId: check.checkId, customName: check.name?.trim() || null, name: bundledCheckKindTitle(check.kind),
    titleTarget: { kind: 'environment', id: environmentId }, targetLabel: null, periodMs: null, domainId: null, address: null,
    expectStatus: null, keyword: null, keyFlow: null };
}

export function projectServiceCheckDefinition(
  source: HealthCheckSourceConfigV1 | null,
  check: Pick<HealthCheckDefinitionV1, 'checkId' | 'kind' | 'binding' | 'config' | 'periodMs'> & Partial<Pick<HealthCheckDefinitionV1, 'name'>>,
  options: ServiceCheckDefinitionReadOptions = {},
): ServiceCheckDefinitionFacts {
  const environmentId = source?.subject.kind === 'environment' ? source.subject.environmentId : null;
  const builtin = check.kind.pluginId === HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1;
  const http = builtin && (check.kind.localId === 'http' || check.kind.localId === 'certificate')
    ? storedHttpConfig.safeParse(check.config) : null;
  const tcp = builtin && check.kind.localId === 'tcp' ? storedTcpConfig.safeParse(check.config) : null;
  const dns = builtin && check.kind.localId === 'dns' ? storedDnsConfig.safeParse(check.config) : null;
  const keyFlow = check.kind.pluginId === TELEMETRY_KEY_FLOW_HEALTH_KIND_V1.pluginId
    && check.kind.localId === TELEMETRY_KEY_FLOW_HEALTH_KIND_V1.localId ? TelemetryKeyFlowConfigV1Schema.safeParse(check.config) : null;
  const binding = check.binding;
  const domainId = binding.kind === 'healthCheck' ? null : binding.domainId;
  const domain = binding.kind !== 'healthCheck' && source?.subject.kind === 'environment'
    ? options.domains?.find(item => item.domain.id === binding.domainId && item.domain.targetLinkId === binding.targetLinkId
      && item.domain.environmentId === environmentId) : undefined;
  const hostname = domain ? readDeploymentDomainAddressV1(domain.content) : null;
  const target = domain && hostname ? readHealthCheckHttpTargetV1({ hostname, healthCheck: domain.content.healthCheck })
    : http?.success ? readHealthCheckHttpTargetV1(http.data) : null;
  const address = domain ? target?.url ?? null : http?.success ? http.data.endpoint : tcp?.success ? `${tcp.data.host}:${tcp.data.port}` : null;
  const labelUrl = target ? new URL(target.url) : null;
  if (labelUrl) { labelUrl.search = ''; labelUrl.hash = ''; }
  const targetHost = labelUrl?.hostname ?? hostname ?? (tcp?.success ? tcp.data.host : dns?.success ? dns.data.hostname : null);
  const addressLabel = labelUrl ? formatDeploymentLiveAddress(labelUrl.href) : address;
  let titleTarget: ServiceCheckTitleTarget | null = null;
  if (targetHost) {
    if (!isLoopbackHostname(targetHost)) titleTarget = { kind: 'host', label: targetHost };
    else if (domain?.content.target?.service) titleTarget = { kind: 'service', label: domain.content.target.service };
    // A watched service's id is generated and names nothing to a person; its address does.
    else if (source?.subject.kind === 'machineService') titleTarget = UUID.test(source.subject.serviceId) && addressLabel
      ? { kind: 'host', label: addressLabel } : { kind: 'service', label: source.subject.serviceId };
    else if (source?.subject.kind === 'environment') titleTarget = { kind: 'environment', id: source.subject.environmentId };
  }
  const name = options.kindName?.(check.kind) ?? bundledCheckKindTitle(check.kind);
  return {
    titleTarget,
    checkId: check.checkId, customName: check.name?.trim() || null, name,
    targetLabel: addressLabel ?? (dns?.success ? `${dns.data.recordType} ${dns.data.hostname}`
      : keyFlow?.success ? keyFlowTargetLabel(keyFlow.data) : null),
    periodMs: check.periodMs, domainId, address,
    expectStatus: target?.expectStatus ?? null,
    keyword: http?.success ? http.data.keyword ?? null : null,
    keyFlow: keyFlow?.success ? keyFlow.data : null,
  };
}

/** A source-only address may choose its first check; an exact address only names the requested check. */
function selectServiceCheck<Check extends { checkId: string }>(checks: readonly Check[], checkId: string | null): Check | undefined {
  return checkId === null ? checks[0] : checks.find(check => check.checkId === checkId);
}

/**
 * One saved Check's settings as its saved source holds them (the automation edit seed). The shown check is the one
 * whose results the detail shows, else the source's first. Nothing is inferred: an unreadable source gives null.
 */
export function readServiceCheckSettings(
  seed: PluginEventAutomationEditSeed | null,
  checkId: string | null,
  options: ServiceCheckDefinitionReadOptions = {},
): ServiceCheckSettings | null {
  if (!seed) return null;
  const parsed = storedHealthSource.safeParse(seed.source.sourceConfig);
  if (!parsed.success) return null;
  const source = parsed.data;
  const check = selectServiceCheck(source.checks, checkId);
  if (!check) return null;
  const builtin = check.kind.pluginId === HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1;
  const kind = builtin && (HEALTH_CHECK_KINDS_V1 as readonly string[]).includes(check.kind.localId)
    ? (check.kind.localId as HealthCheckKindV1) : null;
  const facts = readServiceCheckDefinitions(seed.source, options)?.find(candidate => candidate.checkId === check.checkId);
  return {
    kind,
    address: facts?.address ?? null,
    expectStatus: facts?.expectStatus ?? null,
    keyword: facts?.keyword ?? null,
    keyFlow: facts?.keyFlow ?? null,
    periodMs: check.periodMs,
    failuresBeforeAlert: check.consecutiveFailuresBeforeAlerting,
    alertChannels: source.alerts?.channels.length ?? 0,
    sourceCheckCount: source.checks.length,
    observerMachineId: seed.observation.kind === 'durablePush' ? null : seed.observation.watcherMaterializationRef.machineId,
    subjectMachineId: source.subject.kind === 'machineService' ? source.subject.machineId : null,
    label: seed.source.displayLabel,
    run: { subject: source.subject, check: { checkId: check.checkId, kind: check.kind } },
  };
}

/**
 * A saved Check's Automations subject before it has a result: the saved source's instance and the Check it names
 * (the one its settings read), the same selector the retained results carry once one arrives.
 */
export function serviceCheckSavedAutomationSubject(
  seed: PluginEventAutomationEditSeed | null,
  checkId: string | null,
  serverId: string,
): Extract<AutomationSubjectV1, { kind: 'healthCheck' }> | null {
  if (!seed) return null;
  const parsed = storedHealthSource.safeParse(seed.source.sourceConfig);
  if (!parsed.success) return null;
  const check = selectServiceCheck(parsed.data.checks, checkId);
  return check ? { kind: 'healthCheck', serverId, sourceInstanceId: seed.source.sourceInstanceId, checkId: check.checkId } : null;
}

/**
 * The subject Investigate hands to the one failure-investigation owner: the Domain a Domain-bound check watches, else
 * the Environment it watches. A Machine-service check needs the service's identity (not on the saved source): none.
 */
export function serviceCheckInvestigationSubject(
  seed: PluginEventAutomationEditSeed | null,
  checkId: string | null,
  serverId: string,
): TriageFailureSubjectV1 | null {
  if (!seed) return null;
  const parsed = HealthCheckSourceConfigV1Schema.safeParse(seed.source.sourceConfig);
  if (!parsed.success || parsed.data.subject.kind !== 'environment') return null;
  const environmentId = parsed.data.subject.environmentId;
  const check = selectServiceCheck(parsed.data.checks, checkId);
  if (!check) return null;
  return check.binding.kind === 'domain'
    ? { kind: 'domain', serverId, environmentId, domainId: check.binding.domainId }
    : { kind: 'deploymentEnvironment', serverId, environmentId };
}

/** A Check's state in words, as every Check surface says it (list row, detail facts, latest results). */
export function serviceCheckStatusWord(status: ServiceCheckStatus): string {
  switch (status) {
    case 'up':
      return t('projects.deployments.healthUp');
    case 'down':
      return t('projects.deployments.healthDown');
    case 'degraded':
      // A check that answers but breaks its rule (a Key flow over its limit) is failing; Down is a target that cannot answer.
      return t('projects.deployments.monitoring.statusFailing');
    case 'notChecked':
      return t('projects.deployments.healthNotChecked');
    case 'loading':
      return t('common.loading');
    default:
      return t('projects.deployments.healthUnknown');
  }
}

/**
 * A single result as a fact cell says it: up, down or degraded. An unknown, unchecked or still-loading state is said
 * once by the detail's meta line, so the cell keeps its dash instead of repeating it (null).
 */
export function serviceCheckResultWord(status: ServiceCheckStatus): string | null {
  return status === 'up' || status === 'down' || status === 'degraded' ? serviceCheckStatusWord(status) : null;
}

/** Whether a Check's state needs the person: down is danger, degraded a warning; anything else stays quiet (null). */
export function serviceCheckStatusTone(status: ServiceCheckStatus): 'danger' | 'warning' | null {
  return status === 'down' ? 'danger' : status === 'degraded' ? 'warning' : null;
}

type RetainedCheck = Checks[number];
export type ServiceCheckRecent = Readonly<{
  /** Retained results, newest first; a check from before retention has only its latest. */
  results: readonly RetainedCheck['result'][];
  /** Older results were trimmed inside the window: say the list is incomplete. */
  partial: boolean;
  failingSince: number | null;
  failureStreak: number | null;
}>;

/** One check's retained results and failing streak as the health owner keeps them; nothing is recomputed here. */
export function readServiceCheckRecent(check: RetainedCheck): ServiceCheckRecent {
  const results = check.recentResults ? [...check.recentResults].reverse() : [check.result];
  const failing = check.failingSince !== undefined && check.failingSince !== null;
  return {
    results,
    partial: check.recentResultsCoverage === 'partial',
    failingSince: failing ? check.failingSince! : null,
    failureStreak: failing && check.failureStreak !== undefined ? check.failureStreak : null,
  };
}

export type ServiceCheckBar = Readonly<{
  /** The result's observedAt, or the empty slot's position. */
  key: string;
  tone: ServiceCheckDay['tone'];
  observedAt: number | null;
  status: ServiceCheckStatus | null;
  valueLabel?: string;
  /** The run's measured value: a Key flow's measure only (a probe's response time is not its p95), else its response in ms. */
  value?: number;
}>;
export type ServiceCheckBars = Readonly<{
  bars: readonly ServiceCheckBar[];
  /** Older results were trimmed and the kept ones do not fill the bars: the row says so with its lead mark. */
  partialLead: boolean;
}>;

const RESULT_TONE = { up: 'up', down: 'down', degraded: 'degraded', unknown: 'unknownOnly' } as const;

/**
 * The last `slots` retained results as bars (lab CheckHistoryBars), oldest first, each in its own result's tone. Slots
 * before the first kept result stay empty, so a new check reserves its bars and nothing moves when results arrive.
 */
export function serviceCheckRecentBars(recent: ServiceCheckRecent | null, slots: number, keyFlow?: TelemetryKeyFlowConfigV1 | null): ServiceCheckBars {
  const kept = recent ? recent.results.slice(0, slots).reverse() : [];
  const empty = slots - kept.length;
  return {
    bars: [
      ...Array.from({ length: empty }, (_, index): ServiceCheckBar => ({ key: `empty:${index}`, tone: 'unobserved', observedAt: null, status: null })),
      ...kept.map((result): ServiceCheckBar => {
        const measured = result.measurements;
        const valueLabel = measured?.value !== undefined
          ? keyFlow ? formatServiceCheckKeyFlowValue(keyFlow, measured.value) : `${measured.value} ${measured.unit}`.trim()
          : result.latencyMs === undefined ? undefined : formatServiceCheckLatency(result.latencyMs);
        const value = keyFlow ? measured?.value : measured?.value ?? result.latencyMs;
        return { key: String(result.observedAt), tone: RESULT_TONE[result.status], observedAt: result.observedAt,
          status: result.status, ...(valueLabel === undefined ? {} : { valueLabel }), ...(value === undefined ? {} : { value }) };
      }),
    ],
    partialLead: recent?.partial === true && empty > 0,
  };
}

/** The response trend's window: the Monitoring column and card say "24 h" (D36). */
export const SERVICE_CHECK_RESPONSE_WINDOW_MS = 86_400_000;

/**
 * Retained response observations within `windowMs` before the newest result, oldest first.
 * An observation without timing remains a chart gap; a trimmed history draws a shorter line.
 */
export function serviceCheckResponseSeries(recent: ServiceCheckRecent, windowMs: number): readonly Readonly<{ observedAt: number; latencyMs: number | null }>[] {
  const newest = recent.results[0]?.observedAt;
  if (newest === undefined) return [];
  return recent.results
    .filter((result) => result.observedAt >= newest - windowMs)
    .map((result) => ({ observedAt: result.observedAt, latencyMs: result.latencyMs ?? null }))
    .reverse();
}

/** The average response over the last `count` retained results that carry one ("last N checks"); null when none do. */
export function serviceCheckAverageLatency(recent: ServiceCheckRecent, count: number): Readonly<{ averageMs: number; count: number }> | null {
  const latencies = recent.results.slice(0, count).flatMap((result) => (result.latencyMs === undefined ? [] : [result.latencyMs]));
  return latencies.length === 0 ? null
    : { averageMs: latencies.reduce((sum, value) => sum + value, 0) / latencies.length, count: latencies.length };
}

/** Today's uptime from today's UTC bucket as the owner keeps it (not a rolling 24 h); null before today's first sample. */
export function serviceCheckTodayUptime(history: History, nowMs: number): number | null {
  const todayStart = Math.floor(nowMs / DAY_MS) * DAY_MS;
  return history.days.find((day) => day.dayStartAt === todayStart)?.uptimePercent ?? null;
}

type CheckEnablement = Readonly<{
  triggerId?: string;
  native: Readonly<{ enabled: boolean; triggers?: readonly Readonly<{ id: string; enabled: boolean }>[] }>;
}>;

export function serviceCheckEnabled(row: CheckEnablement): boolean {
  return row.native.enabled && (row.native.triggers?.find(trigger => trigger.id === row.triggerId)?.enabled ?? true);
}

type MonitoredCheck = CheckEnablement & Readonly<{ key: string; lastResults: ConfiguredHealthResultsState;
  definitionFacts: ListedCheck['definitionFacts'] }>;

/** What decides whether a check still speaks for now: whether it runs, and on which Machine. */
export type WatchedServiceCheck = CheckEnablement & Pick<MonitoredCheck, 'definitionFacts'>;

export const NO_OFFLINE_OBSERVERS: ReadonlySet<string> = new Set();

/**
 * Whether a running check has stopped being checked: the Machine that observes it is offline, or the role that runs
 * checks is off there (`offlineObservers`, from useServiceCheckIdleObservers). Its last results are kept, dimmed, and never count as
 * passing. The one decision for the row, its bars, the glance line and Needs you.
 */
export function serviceCheckStale(
  row: WatchedServiceCheck,
  offlineObservers: ReadonlySet<string>,
): boolean {
  if (!serviceCheckEnabled(row) || row.definitionFacts.kind !== 'available') return false;
  const machineId = row.definitionFacts.observerMachineId;
  return machineId !== null && offlineObservers.has(machineId);
}
export type ServiceCheckMonitorSummary = Readonly<{
  down: number;
  degraded: number;
  passing: number;
  /** Running checks whose observing Machine is offline or runs no checks: their last result is not today's answer (serviceCheckStale). */
  notChecked: number;
  /** Running checks whose state needs the person (down, degraded), in list order. */
  needsYou: ReadonlySet<string>;
}>;

/**
 * Monitoring's glance line and its Needs-you section, from each check's reported state (readServiceCheckFacts). Only
 * running checks count: a paused check, one not read yet or one whose state is unknown counts in none.
 */
export function serviceCheckMonitorSummary(
  rows: readonly MonitoredCheck[],
  offlineObservers: ReadonlySet<string> = NO_OFFLINE_OBSERVERS,
): ServiceCheckMonitorSummary {
  let down = 0;
  let degraded = 0;
  let passing = 0;
  let notChecked = 0;
  const needsYou = new Set<string>();
  for (const row of rows) {
    if (!serviceCheckEnabled(row)) continue;
    if (serviceCheckStale(row, offlineObservers)) {
      notChecked += 1;
      continue;
    }
    const status = readServiceCheckFacts(row.lastResults).status;
    if (status === 'down') down += 1;
    else if (status === 'degraded') degraded += 1;
    else if (status === 'up') passing += 1;
    if (serviceCheckStatusTone(status) !== null) needsYou.add(row.key);
  }
  return { down, degraded, passing, notChecked, needsYou };
}

/**
 * Why a result failed, in the words every Check surface uses (detail banner, list row): the answered status against
 * the expected one, a missing keyword, the observer's own reason, and where it was checked from.
 */
export function serviceCheckCauseText(cause: RetainedCheck['result']['cause'] | null | undefined): string | null {
  if (!cause) return null;
  const k = 'projects.deployments.services' as const;
  if (cause.reason === HEALTH_CHECK_DOMAIN_REMOVED_REASON_V1) return t(`${k}.causeAddressRemoved`);
  const answered = cause.httpStatus !== undefined && cause.expectStatus !== undefined && cause.httpStatus !== cause.expectStatus
    ? t(`${k}.causeAnswered`, { status: String(cause.httpStatus), expected: String(cause.expectStatus) })
    : null;
  const missingKeyword = cause.keywordMatched === false ? t(`${k}.causeKeywordMissing`) : null;
  return [
    cause.remedy,
    answered,
    missingKeyword,
    !cause.remedy && !answered && !missingKeyword ? cause.reason : null,
    t(cause.vantage === 'outside' ? `${k}.causeFromOutside` : `${k}.causeFromSameMachine`),
  ].filter((part): part is string => Boolean(part)).join(' · ');
}

/** What an Unknown result says about itself: its address is gone, or where it could only be checked from. */
export function serviceCheckDisclosure(result: Pick<RetainedCheck['result'], 'status' | 'cause'> | null | undefined): string | null {
  if (result?.status !== 'unknown') return null;
  return result.cause?.reason === HEALTH_CHECK_DOMAIN_REMOVED_REASON_V1 ? serviceCheckCauseText(result.cause) : result.cause?.disclosure ?? null;
}

/** A measured value in the words of its flow: latency as time, an error share as a percentage, anything else as is. */
export function formatServiceCheckKeyFlowValue(config: TelemetryKeyFlowConfigV1, value: number): string {
  const measure = config.measure;
  if (measure.kind === 'route' && measure.statistic === 'errorRate') return formatServiceCheckShare(value);
  return measure.kind === 'route' ? formatServiceCheckLatency(value) : String(value);
}

export function formatServiceCheckKeyFlowLimit(config: TelemetryKeyFlowConfigV1): string {
  return config.measure.kind === 'spend'
    ? formatUsageCost(config.threshold.value, 'USD')
    : formatServiceCheckKeyFlowValue(config, config.threshold.value);
}

type ServiceCheckMeasurements = NonNullable<RetainedCheck['result']['measurements']>;

/** A measured value without its saved flow (a colleague's Key flow): the result names its own measure and unit. */
export function formatServiceCheckMeasurement(measured: Pick<ServiceCheckMeasurements, 'measure' | 'unit' | 'value'>): string | null {
  if (measured.value === undefined) return null;
  return measured.measure === 'errorRate' ? formatServiceCheckShare(measured.value)
    : measured.unit === 'ms' ? formatServiceCheckLatency(measured.value)
      // '1' is the unit of a plain count or ratio: the number says it alone.
      : measured.unit === '1' ? String(measured.value) : `${measured.value} ${measured.unit}`.trim();
}

/** What a result says it measured, in the words a saved Key flow uses ("p95", "Error rate", "Spend"). */
export function serviceCheckMeasurementWord(measured: Pick<ServiceCheckMeasurements, 'measure'>): string {
  const k = 'projects.deployments.monitoring' as const;
  return measured.measure === 'errorRate' ? t(`${k}.keyFlowErrors`) : measured.measure === 'spend' ? t(`${k}.keyFlowSpend`) : measured.measure;
}

type ServiceCheckUnitName = 'millisecond' | 'second' | 'minute' | 'hour';
const SERVICE_CHECK_UNIT_FALLBACK: Readonly<Record<ServiceCheckUnitName, string>> = Object.freeze({
  millisecond: 'ms',
  second: 'sec',
  minute: 'min',
  hour: 'hr',
});

const SHARE_OPTIONS = Object.freeze({ style: 'percent', maximumFractionDigits: 1 } as const);

/** An error share ("2.4%"), one decimal, as every Check surface states it: facts, trend heads, routes and results. */
export function formatServiceCheckShare(fraction: number): string {
  try {
    return getCachedNumberFormatter(undefined, SHARE_OPTIONS).format(fraction);
  } catch {
    return `${Math.round(fraction * 1000) / 10}%`;
  }
}

/**
 * A trend window's two ends ("Mon 19:00" … "18:57"), each with its day when it is not today, through the app's one
 * moment formatter, so a 24-hour window never reads as one day running backwards.
 */
export function serviceCheckWindowEnds(since: number, until: number, nowMs: number): readonly [string, string] {
  return [formatMoment(since, nowMs), formatMoment(until, nowMs)];
}

function unknownMeasurementCause(reason: string | undefined, window: string): Readonly<{ text: string; noTraffic: boolean }> {
  if (reason === 'no_traffic') return { text: t('projects.deployments.monitoring.keyFlowNoTraffic', { window }), noTraffic: true };
  return { text: telemetryComparisonReasons(reason ? [reason] : [], key => t(`deploymentTelemetry.comparison.${key}`)).join(' '), noTraffic: false };
}

/** Why a measurement says Unknown, from the result alone (a colleague's Key flow, whose saved flow stays with them). */
export function serviceCheckMeasurementCause(result: Pick<RetainedCheck['result'], 'status' | 'measurements'>): string | null {
  const measured = result.measurements;
  if (result.status !== 'unknown' || !measured) return null;
  return unknownMeasurementCause(measured.reasons?.[0], formatServiceCheckPeriod(measured.window.until - measured.window.since)).text || null;
}

/** Presents the saved measurement or the producer's cause when the result is Unknown. */
export function serviceCheckKeyFlowCause(config: TelemetryKeyFlowConfigV1, result: RetainedCheck['result']): Readonly<{
  text: string | null;
  noTraffic: boolean;
}> {
  const k = 'projects.deployments.monitoring' as const;
  const measured = result.measurements;
  const window = formatServiceCheckPeriod(measured ? measured.window.until - measured.window.since : config.windowMs);
  if (result.status === 'unknown') return unknownMeasurementCause(result.cause?.reason ?? measured?.reasons?.[0], window);
  const text = measured?.value === undefined ? null
    : t(`${k}.keyFlowMeasured`, { measure: serviceCheckKeyFlowMeasureWord(config), value: formatServiceCheckKeyFlowValue(config, measured.value), window,
      limit: formatServiceCheckKeyFlowLimit(config) });
  return { text, noTraffic: false };
}

/** What a Key flow measures, in one word: its latency statistic ("p95"), its error rate, its runtime metric or spend. */
export function serviceCheckKeyFlowMeasureWord(config: TelemetryKeyFlowConfigV1): string {
  const k = 'projects.deployments.monitoring' as const;
  return config.measure.kind === 'route'
    ? (config.measure.statistic === 'errorRate' ? t(`${k}.keyFlowErrors`) : config.measure.statistic)
    : config.measure.kind === 'runtime' ? config.measure.metricName : t(`${k}.keyFlowSpend`);
}

/**
 * A Key flow's latest result as a glance says it under its figure: what it measures, over which window and against
 * which limit ("p95 · last 10 min · limit 800 ms").
 */
function keyFlowRuleText(config: TelemetryKeyFlowConfigV1): string {
  const k = 'projects.deployments.monitoring' as const;
  const window = formatServiceCheckPeriod(config.windowMs);
  return t(`${k}.keyFlowWindowLimit`, { measure: serviceCheckKeyFlowMeasureWord(config), window,
    limit: formatServiceCheckKeyFlowLimit(config) });
}

type ShownDefinition = Extract<ConfiguredCheckDefinitionFacts, { kind: 'available' }>['checks'][number];

/**
 * The definition the detail names (kind, target, cadence): the shown check's, else the source's first, from the
 * inventory's definition facts. Loading and unavailable stay as the owner reports them.
 */
export function serviceCheckShownDefinition(
  facts: ConfiguredCheckDefinitionFacts,
  checkId: string | null,
): Readonly<{ kind: 'loading' }> | Readonly<{ kind: 'unavailable' }> | Readonly<{ kind: 'available'; definition: ShownDefinition }> {
  if (facts.kind !== 'available') return { kind: facts.kind };
  const definition = selectServiceCheck(facts.checks, checkId);
  return definition ? { kind: 'available', definition } : { kind: 'unavailable' };
}

/** An uptime figure alone ("99.98%"), to two decimals, under a heading or detail that already names its span. */
export function serviceCheckUptimeText(percent: number | null): string | null {
  return percent === null ? null : `${Math.round(percent * 100) / 100}%`;
}

/** A Check figure in the reader's units ("5 min", "1.2 s"), shared by the Check detail and the Checks list. */
export function formatServiceCheckUnit(value: number, name: ServiceCheckUnitName): string {
  try {
    return getCachedNumberFormatter(undefined, {
      style: 'unit', unit: name, unitDisplay: 'short', maximumFractionDigits: 1,
    }).format(value);
  } catch {
    return `${Math.round(value * 10) / 10} ${SERVICE_CHECK_UNIT_FALLBACK[name]}`;
  }
}
/** A response or request time: whole milliseconds under a second, else seconds to three figures ("1.42 sec", the p95 precision). */
export function formatServiceCheckLatency(ms: number): string {
  return formatHappierDuration(ms, getAppFormattingLocale());
}
export function formatServiceCheckPeriod(ms: number): string {
  return ms % 3_600_000 === 0 ? formatServiceCheckUnit(ms / 3_600_000, 'hour')
    : ms % 60_000 === 0 ? formatServiceCheckUnit(ms / 60_000, 'minute') : formatServiceCheckUnit(ms / 1000, 'second');
}

/**
 * The heading uses the Check's saved name or its kind and checked subject, the subject alone when the kind has no name.
 * A picker option can use its saved display name when the definition or its Environment title is unavailable.
 */
export function serviceCheckTitle(
  definition: Pick<ServiceCheckDefinitionFacts, 'targetLabel' | 'titleTarget' | 'keyFlow' | 'name' | 'customName'> | null,
  environmentNames?: ReadonlyMap<string, string>,
  savedOptionName?: string,
): Readonly<{ title: string; identifier: boolean }> {
  const fallback = t('projects.deployments.services.checkPageTitle');
  const savedName = savedOptionName === undefined ? undefined : workflowTriggerDisplayNameV1({ name: savedOptionName });
  if (!definition) {
    return { title: savedName ?? fallback, identifier: false };
  }
  const { customName, keyFlow, targetLabel, titleTarget } = definition;
  if (customName?.trim()) return { title: customName.trim(), identifier: false };
  if (keyFlow?.name) return { title: keyFlow.name, identifier: false };
  if (keyFlow && targetLabel) return { title: targetLabel, identifier: true };
  const kind = definition.name ?? fallback;
  const subject = titleTarget?.kind === 'environment' ? environmentNames?.get(titleTarget.id) : titleTarget?.label;
  if (subject) return { title: [definition.name, subject].filter(Boolean).join(' · '), identifier: false };
  return { title: titleTarget?.kind === 'environment' ? savedName ?? kind : kind, identifier: false };
}

type ListedCheck = Readonly<{
  native: Readonly<{ name: string }>;
  definitionFacts: ConfiguredCheckDefinitionFacts;
  lastResults: ConfiguredHealthResultsState;
}>;

/** A row's recent results: the lab's "Last 30 checks" (MONITOR-LAB-1115 Q1, row size). */
export const SERVICE_CHECK_ROW_BARS = 30;

export type ServiceCheckCollectorTrend = Readonly<{
  collectorMachineId: string;
  config: TelemetryKeyFlowConfigV1;
  periodMs: number;
  until: number;
}>;

export type ServiceCheckListFacts = Readonly<{
  title: string;
  /** Show an unnamed Key flow's route or metric in identifier typography. */
  titleIdentifier: boolean;
  /** The checked endpoint or routes, available separately from the heading. */
  targetLabel: string | null;
  /** That endpoint as a row's meta: only what the title does not already name (its path past the titled host). */
  targetMeta: string | null;
  kind: string | null;
  every: string | null;
  lastResult: string | null;
  lastTone: 'danger' | 'warning' | null;
  /** The worst current state across the row's targets (readServiceCheckFacts). */
  status: ServiceCheckStatus;
  /** The shown target's last results as bars. */
  recent: ServiceCheckBars;
  /**
   * The bars' runs that carry a value, oldest first: flagged past a Key flow's limit, else when the run was not up
   * (Home widgets r5 Check dots).
   */
  readings: readonly Readonly<{ at: number; value: number; flagged: boolean }>[];
  /** A Key flow's limit in its own unit, with its label ("Your limit, 1.2 s"); null for every other kind. */
  limit: Readonly<{ value: number; label: string }> | null;
  latencyMs: number | null;
  /** The shown target's retained responses over the 24 hours before its newest result, oldest first (D36 2A/2B). */
  response24h: readonly Readonly<{ observedAt: number; latencyMs: number | null }>[];
  /** What the line shows when it is not responses over 24 hours: a number's last looks. */
  historyLabel?: string;
  /**
   * A Key flow's response trend is the collector's selected history, not its retained check timings (D33, R2-B): the
   * collector that runs it, its saved flow, and the newest result as the window's end. Null for every other kind.
   */
  collectorTrend: ServiceCheckCollectorTrend | null;
  /** The shown target's usual response: the average over its passing results in the bars' window. */
  usualMs: number | null;
  /** The shown target's latest figure in its own words: a Key flow's measured value, else its response time. */
  valueText: string | null;
  valueLabel: string | null;
  /** Under that figure, a Key flow's rule ("p95 · last 10 min · limit 800 ms") or its no-traffic window; null otherwise. */
  ruleText: string | null;
  uptimePercent: number | null;
  failingSince: number | null;
  causeText: string | null;
  observationDisclosure: string | null;
  observerMachineId: string | null;
}>;

/**
 * A check's address as its row's meta, after its title has named the host ("HTTP · billing.acme.dev"): the path beyond
 * it ("/health"), or nothing when the address is that host. A title that is the address itself says none (design N2).
 */
function addressBeyondTitle(
  definition: Pick<ServiceCheckDefinitionFacts, 'targetLabel' | 'titleTarget'> | null,
  titleIsAddress: boolean,
): string | null {
  const label = definition?.targetLabel ?? null;
  if (label === null || titleIsAddress) return null;
  const titled = definition?.titleTarget;
  if (titled?.kind !== 'host' || !label.startsWith(titled.label)) return label;
  const rest = label.slice(titled.label.length);
  return rest === '' || rest === '/' ? null : rest;
}

/**
 * Lists summarize the trigger's worst target. A widget bound to the saved Check uses the first definition,
 * which is the Check the saved options source names for this trigger.
 */
export function serviceCheckListFacts(row: ListedCheck, slots: number = SERVICE_CHECK_ROW_BARS,
    selection: 'aggregate' | 'saved' = 'aggregate'): ServiceCheckListFacts {
  const head = serviceCheckShownDefinition(row.definitionFacts, null);
  const definition = head.kind === 'available' ? head.definition : null;
  let results = row.lastResults;
  if (selection === 'saved' && results.kind === 'available') {
    const result = definition ? selectServiceCheck(results.checks, definition.checkId) : undefined;
    results = { ...results, checks: result ? [result] : NO_CHECKS };
  }
  const facts = readServiceCheckFacts(results);
  const shown = facts.checks.find((check) => serviceCheckStatusTone(check.result.status) !== null)
    ?? facts.checks.find((check) => check.checkId === definition?.checkId) ?? facts.checks[0] ?? null;
  const word = shown ? serviceCheckResultWord(shown.result.status) : null;
  const recent = shown ? readServiceCheckRecent(shown) : null;
  const window = recent?.results.slice(0, slots) ?? [];
  const usual = window.flatMap((result) => (result.status === 'up' && result.latencyMs !== undefined ? [result.latencyMs] : []));
  const observerMachineId = row.definitionFacts.kind === 'available' ? row.definitionFacts.observerMachineId : null;
  const shownDefinition = row.definitionFacts.kind === 'available'
    ? row.definitionFacts.checks.find((check) => check.checkId === shown?.checkId) ?? definition : null;
  const keyFlow = shownDefinition?.keyFlow ?? null;
  // Only a Key flow measures; without its saved flow the result's own measure stands in for the response time.
  const measured = keyFlow ? null : shown?.result.measurements ?? null;
  const keyFlowCause = keyFlow && shown && (serviceCheckStatusTone(shown.result.status) !== null || shown.result.status === 'unknown')
    ? serviceCheckKeyFlowCause(keyFlow, shown.result).text : null;
  const newest = recent?.results[0]?.observedAt;
  const collectorTrend = shownDefinition?.collectorMachineId && keyFlow && newest !== undefined && shownDefinition.periodMs !== null
    ? { collectorMachineId: shownDefinition.collectorMachineId, config: keyFlow, periodMs: shownDefinition.periodMs, until: newest } : null;
  const bars = serviceCheckRecentBars(recent, slots, keyFlow);
  const threshold = keyFlow?.threshold ?? null;
  const named = serviceCheckTitle(definition ? { ...definition, keyFlow } : null,
    row.definitionFacts.kind === 'available' ? row.definitionFacts.environmentNames : undefined);
  return {
    title: named.title,
    titleIdentifier: named.identifier,
    targetLabel: definition?.targetLabel ?? null,
    targetMeta: addressBeyondTitle(definition, named.identifier),
    kind: definition?.name ?? null,
    every: typeof definition?.periodMs === 'number' ? formatServiceCheckPeriod(definition.periodMs) : null,
    lastResult: word ? [word, shown?.result.latencyMs === undefined ? null : formatServiceCheckLatency(shown.result.latencyMs)]
      .filter(Boolean).join(' · ') : null,
    lastTone: shown ? serviceCheckStatusTone(shown.result.status) : null,
    status: facts.status,
    recent: bars,
    readings: bars.bars.flatMap((bar) => bar.observedAt === null || bar.value === undefined ? [] : [{
      at: bar.observedAt, value: bar.value,
      flagged: threshold ? (threshold.operator === 'above' ? bar.value > threshold.value : bar.value < threshold.value)
        : bar.status !== 'up',
    }]),
    limit: keyFlow ? { value: keyFlow.threshold.value, label: t('projects.deployments.monitoring.yourLimit', {
      limit: formatServiceCheckKeyFlowLimit(keyFlow) }) } : null,
    latencyMs: shown?.result.latencyMs ?? null,
    response24h: recent && !keyFlow && !measured ? serviceCheckResponseSeries(recent, SERVICE_CHECK_RESPONSE_WINDOW_MS) : [],
    collectorTrend,
    usualMs: usual.length === 0 ? null : usual.reduce((sum, value) => sum + value, 0) / usual.length,
    valueText: keyFlow ? (shown?.result.measurements?.value === undefined ? null
      : formatServiceCheckKeyFlowValue(keyFlow, shown.result.measurements.value))
      : measured ? formatServiceCheckMeasurement(measured)
      : shown?.result.latencyMs === undefined ? null : formatServiceCheckLatency(shown.result.latencyMs),
    valueLabel: keyFlow ? serviceCheckKeyFlowMeasureWord(keyFlow) : measured ? serviceCheckMeasurementWord(measured) : null,
    ruleText: keyFlow && shown
      ? (shown.result.status === 'unknown' ? keyFlowCause
        : shown.result.measurements?.value === undefined ? null : keyFlowRuleText(keyFlow))
      : null,
    uptimePercent: facts.uptimePercent,
    failingSince: recent?.failingSince ?? null,
    causeText: keyFlow ? keyFlowCause
      : shown && serviceCheckStatusTone(shown.result.status) !== null ? serviceCheckCauseText(shown.result.cause) : null,
    observationDisclosure: serviceCheckDisclosure(shown?.result),
    observerMachineId,
  };
}
