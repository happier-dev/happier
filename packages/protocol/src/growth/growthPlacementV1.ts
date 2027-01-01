import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from 'zod';

export const growthPlacementDestinationSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('machine'), machineId: z.string().min(1) }),
    z.object({ kind: z.literal('cloud') }),
]);

export const growthPlacementSchema = z.discriminatedUnion('kind', [
    ...growthPlacementDestinationSchema.options,
    z.object({
        kind: z.literal('moving'),
        from: growthPlacementDestinationSchema,
        to: growthPlacementDestinationSchema,
        imported: z.boolean(),
    }),
]);

export const growthSnapshotRefSchema = z.object({
    storageKey: z.string().min(1),
    encoding: z.literal('gzip'),
    byteLength: z.number().int().positive(),
});

const growthSeoHistoryRowSchema = z.object({ kind: z.literal('seoHistory'), id: z.string().min(1), value: z.object({ table: z.string().min(1), row: z.json() }) });

export const growthRowSchema = z.discriminatedUnion('kind', [
    z.object({
        kind: z.literal('crawl'),
        id: z.string().min(1),
        value: z.object({
            header: z.json(),
            summary: z.json(),
            snapshot: growthSnapshotRefSchema.optional(),
        }),
    }),
    z.object({ kind: z.literal('crawlPage'), id: z.string().min(1), value: z.object({ crawlId: z.string().min(1), page: z.json() }) }),
    z.object({ kind: z.literal('crawlLink'), id: z.string().min(1), value: z.object({ crawlId: z.string().min(1), sourceUrl: z.string(), targetUrl: z.string() }) }),
    growthSeoHistoryRowSchema,
    z.object({ kind: z.enum(['site', 'finding', 'diff', 'cruxWeek', 'gscDay', 'gscDimension']), id: z.string().min(1), value: z.json() }),
]);

export const growthPlacementRevisionSchema = z.number().int().positive();
export const growthPlacementRecordSchema = z.object({ revision: growthPlacementRevisionSchema, placement: growthPlacementSchema });
export const growthPlacementRefusalSchema = z.object({
    ok: z.literal(false),
    error: z.enum(['placement_conflict', 'import_required', 'destination_unavailable', 'scheduled_posts_pending', 'growth_site_busy']),
});
export const growthPlacementAdmissionRefusalSchema = createAnswerReadSchema(z.strictObject({
    ok: z.literal(false),
    error: z.enum(['growth_plan_required', 'terms_acceptance_required', 'plan_config_unavailable', 'account_not_found']),
}));
export const growthPlacementResultSchema = z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), revision: growthPlacementRevisionSchema, placement: growthPlacementSchema }),
    growthPlacementRefusalSchema,
]);
export const growthPlacementWriteResultSchema = z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true) }),
    growthPlacementRefusalSchema,
]);
export const growthSiteEraseResultSchema = z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true) }),
    z.object({ ok: z.literal(false), error: z.enum(['growth_site_busy', 'placement_conflict']) }),
]);
export const growthPlacementTransferSchema = z.strictObject({
    kind: z.literal('machine'), revision: growthPlacementRevisionSchema,
});

export const growthRowKindSchema = z.enum([
    'crawl', 'crawlPage', 'crawlLink', 'seoHistory', 'site', 'finding', 'diff', 'cruxWeek', 'gscDay', 'gscDimension',
]);
export const growthSeoCrawlAdmissionSchema = z.strictObject({
    ok: z.literal(true), automationId: z.string().min(1), runId: z.string().min(1),
});
export const growthSeoCrawlResponseSchema = z.discriminatedUnion('ok', [
    z.object({
        ok: z.literal(true), crawlId: z.string().min(1), pagesTotal: z.number().int().nonnegative(),
        state: z.enum(['succeeded', 'failed']), failureCode: z.string().nullable(),
        usageSettlementError: z.literal('usage_settlement_failed').optional(),
    }),
    z.object({
        ok: z.literal(false), error: z.string().min(1),
        usageSettlementError: z.literal('usage_settlement_failed').optional(),
    }),
]);
export type GrowthSeoCrawlResponse = z.infer<typeof growthSeoCrawlResponseSchema>;

const speedFormFactorSchema = z.enum(['ALL', 'PHONE', 'DESKTOP', 'TABLET']);
const speedUrl = z.string().url();
export const growthSpeedInputSchema = z.discriminatedUnion('vendor', [
    z.strictObject({ vendor: z.literal('crux'), url: speedUrl,
        scope: z.enum(['origin', 'url']), formFactor: speedFormFactorSchema }),
    z.strictObject({ vendor: z.literal('psi'), url: speedUrl,
        formFactor: speedFormFactorSchema, environmentId: z.string().min(1).nullable(),
        deployId: z.string().min(1).optional(), commitSha: z.string().min(1).optional() }),
]);
export const growthSpeedRefusalSchema = z.strictObject({ ok: z.literal(false), error: z.string().min(1) });
export const growthSpeedRefusalAnswerSchema: typeof growthSpeedRefusalSchema =
  createAnswerReadSchema(growthSpeedRefusalSchema);
export const growthSpeedResultSchema = z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('synced'), periods: z.number().int().positive() }),
    z.strictObject({ status: z.literal('measured'), sample: growthSeoHistoryRowSchema }),
    z.strictObject({ status: z.literal('no_field_data') }),
    z.strictObject({ status: z.literal('up_to_date') }),
    z.strictObject({ status: z.literal('rate_limited') }),
    z.strictObject({ status: z.literal('unavailable'), cause: z.enum([
        'hosted_crux_key_required', 'hosted_psi_setup_required', 'unsupported_lab_form_factor',
    ]) }),
]);
export const growthSpeedResultAnswerSchema: typeof growthSpeedResultSchema =
  createAnswerReadSchema(growthSpeedResultSchema);
export type GrowthSpeedInput = z.infer<typeof growthSpeedInputSchema>;
export type GrowthSpeedResult = z.infer<typeof growthSpeedResultSchema>;

export const GROWTH_INDEXNOW_KEY_PATTERN = /^[a-zA-Z0-9-]{8,128}$/u;

const indexNowHostReceipt = z.object({
    host: z.string().min(1), status: z.enum(['accepted', 'partial', 'refused', 'rate_limited', 'unconfirmed']),
    submitted: z.number().int().nonnegative(), total: z.number().int().nonnegative(),
    httpStatus: z.number().int().optional(), code: z.string().optional(), deploymentId: z.string().nullable().optional(),
    receiptRevision: z.number().int().positive().optional(),
});
export const growthIndexNowResultSchema = z.union([
    z.object({ status: z.enum(['disabled', 'crawl_unavailable', 'no_baseline', 'no_changes']) }),
    z.object({ status: z.literal('settled'), hosts: z.array(indexNowHostReceipt) }),
]);
export const growthIndexNowRetryInputSchema = z.object({
    automationId: z.string().min(1), deploymentId: z.string().min(1), host: z.string().min(1).optional(),
    receiptRevision: z.number().int().positive().optional(),
});
export type GrowthIndexNowHostReceipt = z.infer<typeof indexNowHostReceipt>;
export type GrowthIndexNowResult = z.infer<typeof growthIndexNowResultSchema>;
export type GrowthIndexNowRetryInput = z.infer<typeof growthIndexNowRetryInputSchema>;

export const growthSiteRowsPageSchema = z.object({ rows: z.array(growthRowSchema) });
export const growthSiteRowSelectionSchema = z.strictObject({
    kind: growthRowKindSchema,
    ids: z.array(z.string().min(1)),
});
export type GrowthSiteRowsSelection = Readonly<{ take: number; afterId?: string; idPrefix?: string }>
    | Readonly<{ ids: readonly string[] }>;
export const growthSiteRowsCountSchema = z.object({ count: z.number().int().nonnegative() });
const bingMetrics = {
    clicks: z.number(), impressions: z.number(), ctr: z.number().nullable(), position: z.number().nullable(),
};
export const growthBingObservationSchema = z.strictObject({
    property: z.url({ protocol: /^https?$/ }),
    daily: z.array(z.strictObject({ date: z.iso.date(), ...bingMetrics })),
    dimensions: z.array(z.strictObject({
        dimension: z.enum(['query', 'page']), key: z.string().min(1), incomplete: z.literal(true),
        windowStart: z.iso.date(), windowEnd: z.iso.date(), ...bingMetrics,
    }).refine(row => row.windowStart === row.windowEnd)),
});
export type GrowthBingObservation = z.infer<typeof growthBingObservationSchema>;

export const growthCloudImportPageSchema = z.strictObject({
    revision: growthPlacementRevisionSchema,
    rows: z.array(growthRowSchema),
});

export type GrowthPlacementDestination = z.infer<typeof growthPlacementDestinationSchema>;
export type GrowthPlacement = z.infer<typeof growthPlacementSchema>;
export type GrowthPlacementRecord = z.infer<typeof growthPlacementRecordSchema>;
export type GrowthPlacementResult = z.infer<typeof growthPlacementResultSchema>;
export type GrowthPlacementWriteResult = z.infer<typeof growthPlacementWriteResultSchema>;
export type GrowthSiteEraseResult = z.infer<typeof growthSiteEraseResultSchema>;
export type GrowthPlacementTransfer = z.infer<typeof growthPlacementTransferSchema>;
export type GrowthRow = z.infer<typeof growthRowSchema>;
export type GrowthSnapshotRef = z.infer<typeof growthSnapshotRefSchema>;

/** Cloud remains the readable history source until a Cloud-to-Machine move cuts over. */
export function growthPlacementHasCloudHistory(record: GrowthPlacementRecord | null): boolean {
    return record?.placement.kind === 'cloud'
        || (record?.placement.kind === 'moving' && record.placement.from.kind === 'cloud');
}
