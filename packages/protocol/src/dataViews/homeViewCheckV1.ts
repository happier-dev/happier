import { openBrokerAnswerV1, sealBrokerAnswerV1 } from '../broker/brokerOAuthV1.js';
import { brokerBase64UrlSchemaV1 } from '../broker/brokerEntryV1.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { AutomationTriggerRevisionSchema } from '../automations/automationTriggerIdentity.js';
import { WorkflowMetricCrossingV1Schema, type WorkflowMetricCrossingV1 } from '../workflows/workflowMetricAnomalyV1.js';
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

const HOME_VIEW_CHECK_ANSWER_KIND = 'data-view-delivery-crossing';

const plainInvestigationEvidence = () => z.strictObject({ t: z.literal('plain'), v: WorkflowMetricCrossingV1Schema });

export const BrokerHomeViewCheckInvestigationV1Schema = lazyZodSchema(() => z.strictObject({
  at: AutomationOccurredAtV1Schema,
  evidence: z.discriminatedUnion('t', [
    plainInvestigationEvidence(),
    z.strictObject({ t: z.literal('encrypted'), c: z.string().check(brokerBase64UrlSchemaV1) }),
  ]),
}).check(z.refine(({ at, evidence }) => evidence.t === 'encrypted' || evidence.v.period.to === at)));
export type BrokerHomeViewCheckInvestigationV1 = z.infer<typeof BrokerHomeViewCheckInvestigationV1Schema>;

export const HOSTED_DATA_VIEW_BROKER_REVIEW_CONTENT_KIND = 'plugin_collection_private_payload';

export const EncryptedHostedDataViewBrokerReviewV1Schema = lazyZodSchema(() =>
  z.strictObject({ t: z.literal('encrypted'), c: z.string().check(z.minLength(1)) }));
export const HostedDataViewBrokerReviewReadingGrantV1Schema = lazyZodSchema(() => z.strictObject({
  answerKey: z.string().check(z.refine(value => decodeCanonicalBase64UrlFixedLength(value, 32) !== null)),
  brokerId: DeploymentIdentifierV1Schema,
  homeId: DeploymentIdentifierV1Schema,
  triggerRevision: AutomationTriggerRevisionSchema,
}));
export const HostedDataViewBrokerReviewAddressV1Schema = lazyZodSchema(() => z.object({
  automationId: z.string(), triggerId: z.string(), artifactId: z.string(),
}));
export const HostedDataViewBrokerReviewReadingGrantsV1Schema = lazyZodSchema(() =>
  z.record(z.uuid(), HostedDataViewBrokerReviewReadingGrantV1Schema));

export const HomeViewCheckInvestigationV1Schema = lazyZodSchema(() => z.strictObject({
  at: AutomationOccurredAtV1Schema,
  evidence: z.discriminatedUnion('t', [
    plainInvestigationEvidence(),
    z.strictObject({ t: z.literal('encrypted'), c: z.string().check(z.minLength(1)), key: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('broker_review'), permissionId: z.uuid(), reviewCiphertext: z.string().check(z.minLength(1)) }),
      z.strictObject({ kind: z.literal('account') }),
    ]) }),
  ]),
}).check(z.refine(({ at, evidence }) => evidence.t === 'encrypted' || evidence.v.period.to === at)));
export type HomeViewCheckInvestigationV1 = z.infer<typeof HomeViewCheckInvestigationV1Schema>;

const HomeViewCheckAccountSealedCrossingV1Schema = lazyZodSchema(() => z.strictObject({
  scope: HomeViewCheckReachedEvidenceV1Schema,
  crossing: WorkflowMetricCrossingV1Schema,
}));

export function sealHomeViewCheckInvestigationV1(
  crossing: WorkflowMetricCrossingV1, permissionId: string, viewRevision: number,
  answerKey: Uint8Array, randomBytes: (length: number) => Uint8Array,
) {
  const at = crossing.period.to;
  const c = sealBrokerAnswerV1(answerKey, `${permissionId}:${viewRevision}:${at}`, HOME_VIEW_CHECK_ANSWER_KIND, crossing, randomBytes);
  return { at, evidence: { t: 'encrypted' as const, c } };
}

export async function openHomeViewCheckInvestigationV1(
  investigation: HomeViewCheckInvestigationV1,
  scope: HomeViewCheckReachedEvidenceV1 & { homeId: string },
  openAccountBlob: (kind: typeof HOSTED_DATA_VIEW_BROKER_REVIEW_CONTENT_KIND | 'automation_trigger_evidence', ciphertext: string) => Promise<unknown>,
): Promise<WorkflowMetricCrossingV1 | null> {
  const { at, evidence } = investigation;
  if (at !== scope.at || evidence.t !== 'encrypted') return null;
  if (evidence.key.kind === 'account') {
    const sealed = HomeViewCheckAccountSealedCrossingV1Schema.safeParse(await openAccountBlob('automation_trigger_evidence', evidence.c));
    if (!sealed.success) return null;
    const { scope: ownerScope, crossing } = sealed.data;
    return ownerScope.automationId === scope.automationId && ownerScope.triggerId === scope.triggerId
      && ownerScope.viewId === scope.viewId && ownerScope.viewRevision === scope.viewRevision && ownerScope.at === at
      && crossing.period.to === at ? crossing : null;
  }
  const { permissionId, reviewCiphertext } = evidence.key;
  const review = z.extend(HostedDataViewBrokerReviewAddressV1Schema, {
    readingGrants: HostedDataViewBrokerReviewReadingGrantsV1Schema,
  }).safeParse(await openAccountBlob(HOSTED_DATA_VIEW_BROKER_REVIEW_CONTENT_KIND, reviewCiphertext));
  if (!review.success || review.data.automationId !== scope.automationId || review.data.triggerId !== scope.triggerId
    || review.data.artifactId !== scope.viewId) return null;
  const grant = review.data.readingGrants[permissionId];
  if (!grant || grant.homeId !== scope.homeId) return null;
  const answerKey = decodeCanonicalBase64UrlFixedLength(grant.answerKey, 32);
  if (!answerKey) return null;
  try {
    const crossing = openBrokerAnswerV1(answerKey, `${permissionId}:${scope.viewRevision}:${at}`,
      HOME_VIEW_CHECK_ANSWER_KIND, evidence.c, WorkflowMetricCrossingV1Schema);
    return crossing?.period.to === at ? crossing : null;
  } finally {
    answerKey.fill(0);
  }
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
