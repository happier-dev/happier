import { advanceConsecutiveFailures } from '../observations/advanceConsecutiveFailures.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema, lazyDefinition } from '../lazyZodSchema.js';
import { asProtocolZod, projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { SessionInputForgeEvidenceV1Schema } from '../sessions/messages/sessionInputForgeEvidenceV1.js';
import { DeploymentIdentifierV1Schema, DeploymentTimestampV1Schema } from './deploymentIdentifiersV1.js';
import { DeploymentDomainCertificateRenewalObservationV1Schema,
  type DeploymentDomainCertificateRenewalObservationV1 } from './deploymentDomainCertificateRenewalV1.js';
export { DeploymentDomainCertificateRenewalObservationV1Schema,
  type DeploymentDomainCertificateRenewalObservationV1 };
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { MACHINE_STORAGE_DOCKER_PRUNE_ACTION_ID } from '../actions/specs/storageActionIdsV1.js';
import { MACHINE_STORAGE_DOCKER_PRUNE_UNUSED_SELECTION } from '../storage/storageV1.js';

/** Finite built-ins; installed qualified kinds use the contribution catalog. */
export const HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 = 'happier.machine.services';
/** Public client Action: opens the saved-check editor without executing setup. */
export const HEALTH_CHECK_SETUP_OPEN_ACTION_REF_V1 = {
  pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'health/open-setup',
} as const;
export const HEALTH_CHECK_SETUP_ACTION_REF_V1 = {
  pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'health/setup',
} as const;
/** Reads the saved observer's member projection using R16 admission. */
export const ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1 = {
    pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'health/environment/read',
} as const;
/** One pass over the due saved checks of the signed requester, asked for by the daemon that keeps their sign-in. */
export const SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1 = {
    pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'saved-checks/observe',
} as const;
export const EnvironmentSavedHealthReadActionMetadataV1 = {
    title: 'Read Environment health results',
    description: 'Read saved checks and retained observations from their Environment watcher.',
    scopes: ['global', 'machine'],
    surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'],
    dangerLevel: 'safe',
    readOnly: true,
    execution: { target: 'daemon' },
} as const;
export const EnvironmentSavedHealthReadInputV1Schema = lazyZodSchema(() => z.strictObject({
    serverId: DeploymentIdentifierV1Schema,
    environmentId: DeploymentIdentifierV1Schema,
    triggerIds: z.array(DeploymentIdentifierV1Schema).check(z.minLength(1)),
}));
export type EnvironmentSavedHealthReadInputV1 = z.infer<typeof EnvironmentSavedHealthReadInputV1Schema>;
export const EnvironmentSavedHealthReadInputV1ProtocolSchema = lazyDefinition(() => projectZodProtocolSchema(EnvironmentSavedHealthReadInputV1Schema));
export const HEALTH_CHECK_EVENT_REFS_V1 = {
  status: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'health-status' },
  failed: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'health-check-failed' },
  recovered: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'health-check-recovered' },
} as const;
/** Home-authored status metadata is independent of Machine-authored private Event evidence. */
export const HOME_MONITOR_EVENT_REFS_V1 = {
  monitor: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'home-monitor' },
  daemonOffline: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'daemon-offline' },
  failed: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'home-monitor-failed' },
  recovered: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'home-monitor-recovered' },
} as const;

export function isHomeMonitorTransitionEventV1(ref: Readonly<{ pluginId: string; localId: string }>): boolean {
  return ref.pluginId === HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1
    && (ref.localId === HOME_MONITOR_EVENT_REFS_V1.failed.localId || ref.localId === HOME_MONITOR_EVENT_REFS_V1.recovered.localId
      || ref.localId === HOME_MONITOR_EVENT_REFS_V1.daemonOffline.localId);
}
/** A check the Home runs itself: the source it is saved under, or an event only the Home writes. */
export function isHomeMonitorEventV1(ref: Readonly<{ pluginId?: unknown; localId?: unknown }>): boolean {
  return Object.values(HOME_MONITOR_EVENT_REFS_V1).some(own => own.pluginId === ref.pluginId && own.localId === ref.localId);
}
/** Why a check of an address says unknown once that address is gone from its Environment. */
export const HEALTH_CHECK_DOMAIN_REMOVED_REASON_V1 = 'domain_removed';

export const HEALTH_CHECK_KINDS_V1 = ['http', 'certificate', 'tcp', 'dns', 'heartbeat'] as const;
/** Only this bounded metadata can accompany an E2EE template as Home-authored evidence. */
const HomeMonitorIncidentPayloadV1Schema = lazyZodSchema(() => {
  const monitorKind = z.enum([...HEALTH_CHECK_KINDS_V1, 'daemon_offline']);
  return z.discriminatedUnion('transition', [
    z.strictObject({ monitorKind, transition: z.literal('recovered') }),
    z.strictObject({ monitorKind, transition: z.literal('failed'), options: z.tuple([
      z.strictObject({ kind: z.literal('investigateAndDraftFixPr') }),
      z.strictObject({
        kind: z.literal('deterministicRemediation'), actionId: z.literal(MACHINE_STORAGE_DOCKER_PRUNE_ACTION_ID),
        approval: z.literal('required'),
        target: z.discriminatedUnion('kind', [
          z.strictObject({ kind: z.literal('chooseMachine') }),
          z.strictObject({ kind: z.literal('machine'), machineId: DeploymentIdentifierV1Schema }),
        ]),
        selection: z.strictObject({ kind: z.literal(MACHINE_STORAGE_DOCKER_PRUNE_UNUSED_SELECTION) }),
      }),
    ]) }),
  ]);
});
export type HomeMonitorIncidentPayloadV1 = z.infer<typeof HomeMonitorIncidentPayloadV1Schema>;
export const HomeMonitorTransitionPayloadV1Schema = lazyZodSchema(() => z.union([
  HomeMonitorIncidentPayloadV1Schema,
  z.strictObject({ transition: z.enum(['failed', 'recovered']) }), // Retained runs predate structured incidents.
]));

export function readHomeMonitorRemediationV1(evidence: Readonly<{
  eventRef: Readonly<{ pluginId: string; localId: string }>;
  payload: unknown;
}>) {
  if (!isHomeMonitorTransitionEventV1(evidence.eventRef)) return null;
  const parsed = HomeMonitorIncidentPayloadV1Schema.safeParse(evidence.payload);
  return parsed.success && parsed.data.transition === 'failed' ? parsed.data.options[1] : null;
}

export const HealthCheckKindV1Schema = lazyZodSchema(() => z.enum(HEALTH_CHECK_KINDS_V1));
export type HealthCheckKindV1 = z.infer<typeof HealthCheckKindV1Schema>;
export const HEALTH_CHECK_STATUS_VALUES = ['up', 'down', 'degraded', 'unknown'] as const;
export const HealthCheckStatusV1Schema = lazyZodSchema(() => z.enum(HEALTH_CHECK_STATUS_VALUES));
export type HealthCheckStatusV1 = z.infer<typeof HealthCheckStatusV1Schema>;

/** Daemon and Home both group degraded and down, and establish the first healthy baseline silently. */
export function readHealthCheckTransitionV1(input: Readonly<{
  status: HealthCheckStatusV1; previousStatus?: HealthCheckStatusV1; consecutiveFailures: number; threshold: number;
}>): { consecutiveFailures: number; settled: boolean; transition: 'failed' | 'recovered' | null } {
  const { status, previousStatus } = input;
  const consecutiveFailures = advanceConsecutiveFailures(input.consecutiveFailures, status !== 'up' && status !== 'unknown');
  if (status === 'unknown' || (status !== 'up' && consecutiveFailures < input.threshold)) {
    return { consecutiveFailures, settled: false, transition: null };
  }
  const changed = previousStatus === undefined || (previousStatus === 'up') !== (status === 'up');
  return { consecutiveFailures, settled: true,
    transition: !changed ? null : status !== 'up' ? 'failed' : previousStatus === undefined ? null : 'recovered' };
}

export const HealthCheckProbeVantageV1Schema = lazyZodSchema(() => z.enum(['sameMachine', 'outside']));

/** Finite producer diagnostics share the health Action's recursively closed
 * publication contract; retained readers own additive-field projection. */
export const HealthCheckCauseV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.union([HealthCheckKindV1Schema, asProtocolZod(PluginContributionIdentityV1Schema)]),
    vantage: HealthCheckProbeVantageV1Schema,
    /** Absent when the Home looked, not one of the person's computers. */
    observerMachineId: z.optional(z.string()),
    reason: z.optional(z.string()),
    httpStatus: z.optional(z.number().check(z.int())),
    expectStatus: z.optional(z.number().check(z.int())),
    providerCode: z.optional(z.number().check(z.int())),
    keywordMatched: z.optional(z.boolean()),
    recordType: z.optional(z.string()),
    fingerprint256: z.optional(z.string()),
    notBefore: z.optional(z.number()),
    notAfter: z.optional(z.number()),
    disclosure: z.optional(z.string()),
    requiredFact: z.optional(z.string()),
    remedy: z.optional(z.string()),
}));

/** The producer and coverage of a finite measurement, independent of the presentation consuming it. */
export const MeasurementProvenanceV1Schema = lazyZodSchema(() => z.strictObject({
    basis: z.enum(['metric_points', 'sampled_spans', 'mixed_telemetry', 'catalog_estimate', 'provider_reported', 'product_events']),
    producers: z.array(z.strictObject({ serviceName: z.optional(z.string()),
        serviceVersion: z.optional(z.string()), serviceInstanceId: z.optional(z.string()) })),
    window: z.strictObject({ since: DeploymentTimestampV1Schema, until: DeploymentTimestampV1Schema }),
    // OTLP emitter intervals preserve sub-millisecond precision.
    observedWindow: z.optional(z.strictObject({ since: z.number().check(z.nonnegative()), until: z.number().check(z.nonnegative()) })),
    completeness: z.enum(['complete', 'partial', 'unknown']),
    reasons: z.array(z.string()),
}));

/** Finite numeric observations only. Raw telemetry and trends stay at their producer. */
const measured = lazyZodSchema(() => z.strictObject({
    measure: z.string(), value: z.optional(z.number()), unit: z.string(),
    ...MeasurementProvenanceV1Schema.shape,
    p50Ms: z.optional(z.number().check(z.nonnegative())),
    p95Ms: z.optional(z.number().check(z.nonnegative())),
    errorRate: z.optional(z.number().check(z.minimum(0), z.maximum(1))),
    requestCount: z.optional(z.number().check(z.int(), z.nonnegative())),
}));

/**
 * Data only. As for incumbent Forge alert evidence, its enclosing Action/Event
 * owns the byte budget. Producers project facts, never bodies or credentials.
 * Request freshness is returned to the requester; equal ticks are not persisted.
 */
export type HealthCheckCauseV1 = z.infer<typeof HealthCheckCauseV1Schema>;
export const HealthCheckResultV1Schema = lazyZodSchema(() => z.strictObject({
    status: HealthCheckStatusV1Schema,
    observedAt: DeploymentTimestampV1Schema,
    latencyMs: z.optional(z.number().check(z.nonnegative())),
    cause: z.optional(HealthCheckCauseV1Schema),
    measurements: z.optional(measured),
    certificateRenewal: z.optional(DeploymentDomainCertificateRenewalObservationV1Schema),
    evidence: asProtocolZod(SessionInputForgeEvidenceV1Schema),
}));
export type HealthCheckResultV1 = z.infer<typeof HealthCheckResultV1Schema>;
export const HealthCheckResultV1ProtocolSchema = lazyDefinition(() => projectZodProtocolSchema(HealthCheckResultV1Schema));

/** Observations for Environment members omit private probe evidence and causes. */
const environmentHealthSampleSchema = lazyZodSchema(() => z.pick(HealthCheckResultV1Schema, {
    status: true, observedAt: true, latencyMs: true, measurements: true,
}));
export const EnvironmentHealthSampleV1ProtocolSchema = lazyDefinition(() => projectZodProtocolSchema(environmentHealthSampleSchema));
