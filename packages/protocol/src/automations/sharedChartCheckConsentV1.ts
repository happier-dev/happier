import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { AutomationTriggerReferenceV1Schema } from './automationTriggerIdentity.js';

const id = lazyZodSchema(() => z.string().check(z.minLength(1)));

export const SharedChartCheckRecipientV1Schema = lazyZodSchema(() => z.strictObject({
    accountId: id,
    state: z.enum(['asked', 'accepted']),
    requestId: id,
}));
export type SharedChartCheckRecipientV1 = z.infer<typeof SharedChartCheckRecipientV1Schema>;
export const SharedChartCheckRecipientsV1Schema = lazyZodSchema(() => z.array(SharedChartCheckRecipientV1Schema));

export const SharedChartCheckConsentV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('owner'), recipients: SharedChartCheckRecipientsV1Schema }),
    z.strictObject({ kind: z.literal('editor'), recipients: SharedChartCheckRecipientsV1Schema }),
    z.strictObject({
        kind: z.literal('viewer'),
        myConsent: z.nullable(z.strictObject({
            state: SharedChartCheckRecipientV1Schema.shape.state,
            requestId: SharedChartCheckRecipientV1Schema.shape.requestId,
        })),
    }),
]));
export type SharedChartCheckConsentV1 = z.infer<typeof SharedChartCheckConsentV1Schema>;

export const SharedChartCheckConsentMutationV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('ask') }),
    z.strictObject({ kind: z.literal('answer'), requestId: id, decision: z.enum(['accept', 'decline']) }),
    z.strictObject({ kind: z.literal('stop') }),
    z.strictObject({ kind: z.literal('remove'), accountId: id }),
]));
export type SharedChartCheckConsentMutationV1 = z.infer<typeof SharedChartCheckConsentMutationV1Schema>;

export const SharedChartCheckConsentSuccessV1Schema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(true), consent: SharedChartCheckConsentV1Schema,
}));
export const SharedChartCheckConsentSuccessV1AnswerSchema: typeof SharedChartCheckConsentSuccessV1Schema =
  createAnswerReadSchema(SharedChartCheckConsentSuccessV1Schema);
export const SharedChartCheckConsentRefusalV1Schema = lazyZodSchema(() => z.strictObject({
    ok: z.literal(false), error: z.enum(['check_not_found', 'request_not_found', 'notice_not_delivered']),
}));
export type SharedChartCheckConsentResultV1 =
    z.infer<typeof SharedChartCheckConsentSuccessV1Schema> | z.infer<typeof SharedChartCheckConsentRefusalV1Schema>;

export const SHARED_CHART_CHECK_CONSENT_HTTP_PATH_V1 = '/v3/automations/:automationId/triggers/:triggerId/shared-chart-consent';
export function sharedChartCheckConsentPathV1(check: Readonly<{ automationId: string; triggerId: string }>): string {
    return SHARED_CHART_CHECK_CONSENT_HTTP_PATH_V1
        .replace(':automationId', encodeURIComponent(check.automationId))
        .replace(':triggerId', encodeURIComponent(check.triggerId));
}

/** The owner resolves the names on their device. The answer itself is also private. */
export const SharedChartCheckConsentNoticeSourceV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('host'),
    topic: z.literal('shared_chart_check_consent'),
    event: z.enum(['asked', 'accepted', 'declined']),
    checkRef: AutomationTriggerReferenceV1Schema,
    requesterAccountId: id,
    requestId: id,
}));
export type SharedChartCheckConsentNoticeSourceV1 = z.infer<typeof SharedChartCheckConsentNoticeSourceV1Schema>;

export const SharedChartCheckOccurrenceKindV1Schema = lazyZodSchema(() => z.enum(['noticed', 'recovered']));
export type SharedChartCheckOccurrenceKindV1 = z.infer<typeof SharedChartCheckOccurrenceKindV1Schema>;

export const SharedChartCheckNoticeSourceV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('host'),
    topic: z.literal('shared_chart_check'),
    event: SharedChartCheckOccurrenceKindV1Schema,
    occurredAtMs: z.number().check(z.int(), z.nonnegative()),
    chartRef: z.strictObject({ artifactId: id }),
}));
export type SharedChartCheckNoticeSourceV1 = z.infer<typeof SharedChartCheckNoticeSourceV1Schema>;
