import { ArtifactRevisionV1Schema } from '../artifacts/artifactRevisionV1.js';
import { ANALYTICS_VIEWS_PLUGIN_ID } from '../artifacts/artifactActionIdsV1.js';
import { AutomationOccurrenceKeyV1Schema } from '../automations/automationOccurrenceKeyV1.js';
import { AutomationOccurredAtV1Schema } from '../automations/automationOccurredAtV1.js';
import { AutomationTriggerReferenceV1Schema } from '../automations/automationTriggerIdentity.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { WorkflowMetricGranularityV1Schema } from '../workflows/workflowMetricSeriesV1.js';
import { z } from '../zodRuntimePolicy.js';

export const HOME_VIEW_CHECK_BINDING_MISMATCH_V1 = 'home_view_check_binding_mismatch';

export const HOME_VIEW_CHECK_REACHED_EVENT_REF_V1 = {
  pluginId: ANALYTICS_VIEWS_PLUGIN_ID,
  localId: 'home-view-check-reached',
} as const;

export const HomeViewCheckReachedEventRefV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: z.literal(HOME_VIEW_CHECK_REACHED_EVENT_REF_V1.pluginId),
  localId: z.literal(HOME_VIEW_CHECK_REACHED_EVENT_REF_V1.localId),
}));

export function isHomeViewCheckReachedEventV1(ref: Readonly<{ pluginId?: unknown; localId?: unknown }>): boolean {
  return ref.pluginId === HOME_VIEW_CHECK_REACHED_EVENT_REF_V1.pluginId
    && ref.localId === HOME_VIEW_CHECK_REACHED_EVENT_REF_V1.localId;
}

/** Public routing can select candidates. Only the signed Workflow binding authorizes its own start. */
export const HomeViewCheckLocatorV1Schema = lazyZodSchema(() => z.strictObject({
  ...AutomationTriggerReferenceV1Schema.shape,
  viewId: DeploymentIdentifierV1Schema,
  viewRevision: DeploymentRevisionV1Schema,
}));
export type HomeViewCheckLocatorV1 = z.infer<typeof HomeViewCheckLocatorV1Schema>;

/** Home may report a crossing, never its measurement, limit or title. */
export const HomeViewCheckReachedEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
  ...HomeViewCheckLocatorV1Schema.shape,
  at: AutomationOccurredAtV1Schema,
  reached: z.literal(true),
}));
export type HomeViewCheckReachedEvidenceV1 = z.infer<typeof HomeViewCheckReachedEvidenceV1Schema>;

export function isPublicHomeViewCheckReachedEvidenceV1(evidence: Readonly<{
  payload: unknown;
  occurredAt: number;
  subjectContexts?: unknown;
}>): boolean {
  if (evidence.subjectContexts !== undefined) return false;
  const parsed = HomeViewCheckReachedEvidenceV1Schema.safeParse(evidence.payload);
  return parsed.success && parsed.data.at === evidence.occurredAt;
}

/** Account-authored source and exact Artifact pin retained with the Workflow Definition. */
export const HomeViewCheckBindingV1Schema = lazyZodSchema(() => z.strictObject({
  ...AutomationTriggerReferenceV1Schema.shape,
  viewRef: z.strictObject({ artifactId: DeploymentIdentifierV1Schema, revision: ArtifactRevisionV1Schema }),
  granularity: WorkflowMetricGranularityV1Schema,
}));
export type HomeViewCheckBindingV1 = z.infer<typeof HomeViewCheckBindingV1Schema>;

export const START_HOME_VIEW_CHECK_RESPONSE_HTTP_PATH_V1 = '/v3/automations/:automationId/triggers/:triggerId/start-check-response';

export function startHomeViewCheckResponsePathV1(ref: Readonly<{ automationId: string; triggerId: string }>): string {
  return START_HOME_VIEW_CHECK_RESPONSE_HTTP_PATH_V1
    .replace(':automationId', () => encodeURIComponent(ref.automationId))
    .replace(':triggerId', () => encodeURIComponent(ref.triggerId));
}

export const StartHomeViewCheckResponseInputV1Schema = lazyZodSchema(() => z.strictObject({
  at: AutomationOccurredAtV1Schema,
  occurrenceKey: AutomationOccurrenceKeyV1Schema,
}));
export type StartHomeViewCheckResponseInputV1 = z.infer<typeof StartHomeViewCheckResponseInputV1Schema>;

export const StartHomeViewCheckResponseResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('run'), runId: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('blocked'), reason: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('unavailable') }),
]));
export type StartHomeViewCheckResponseResultV1 = z.infer<typeof StartHomeViewCheckResponseResultV1Schema>;
