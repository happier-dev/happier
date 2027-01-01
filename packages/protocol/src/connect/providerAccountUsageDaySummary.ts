import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';
import type { RecoverySelectedResealHistory } from '../auth/recoveryHistoryV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { isAccountScopedBlobCiphertextForKind, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext, type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy } from '../crypto/accountScopedCipher.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { PROVIDER_ACCOUNT_USAGE_DAY_MS, ProviderAccountUsageReadErrorV1, ProviderAccountUsageRecordIdSchema } from './providerAccountUsagePrimitives.js';
import { PackedProviderAccountUsageDaySummaryV1Schema, packProviderAccountUsageDaySummaryV1,
  unpackProviderAccountUsageDaySummaryV1, PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_ENCODING } from './providerAccountUsageDaySummaryEncoding.js';
import { ProviderAccountUsageDaySummaryV1Schema, matchesProviderAccountUsageDaySummaryIdentityV1, type ProviderAccountUsageDaySummaryV1 } from './providerAccountUsageDaySummaryModel.js';
import { QualifiedConnectedServiceUsageSourceV4Schema, QualifiedProviderAccountUsageRecordResponseV4Schema } from './qualifiedConnectedAccountProjectionsV4.js';
import { QualifiedConnectedAccountQuotaNotFoundV4Schema, QualifiedConnectedAccountQuotaQueryV4Schema, QualifiedConnectedAccountQuotaResponseV4Schema,
  QualifiedConnectedServiceUsageSourceResolutionV4Schema, QualifiedProviderAccountUsageOwnershipErrorV4Schema,
  QualifiedProviderAccountUsageReadFailureV4Schema } from './qualifiedConnectedAccountsV4.js';
import { ProviderAccountUsagePageProjectionDemandV1Schema, ProviderAccountUsagePageProjectionReadV1Schema } from './providerAccountUsagePageProjection.js';
import { parseBrokerQuotaFreshnessHeader, ProviderBrokerQuotaOpenRequestV4Schema, ProviderBrokerQuotaOpenResponseV4Schema } from '../providers/brokerRouteGrantV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { SessionIdSchema } from '../sessions/idsV1.js';
import { ConnectedAccountServiceIdentityV1Schema } from './qualifiedConnectedAccountPersistence.js';

export { packProviderAccountUsageDaySummaryV1, PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_ENCODING } from './providerAccountUsageDaySummaryEncoding.js';

export { PROVIDER_ACCOUNT_USAGE_DAY_MS } from './providerAccountUsagePrimitives.js';
const Time = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));
const Day = lazyZodSchema(() => Time.check(z.refine(value => value % PROVIDER_ACCOUNT_USAGE_DAY_MS === 0)));
export { ProviderAccountUsageDaySummaryWindowV1Schema, ProviderAccountUsageDaySummaryV1Schema, type ProviderAccountUsageDaySummaryV1,
  matchesProviderAccountUsageDaySummaryIdentityV1, buildProviderAccountUsageDaySummaryV1, deriveProviderAccountUsageDayQuotaHistoryV1 } from './providerAccountUsageDaySummaryModel.js';
export const ProviderAccountUsageDaySummaryCoverageV1Schema = lazyZodSchema(() => z.strictObject({
  observationCount: z.number().check(z.int(), z.nonnegative()),
  frontier: z.nullable(z.strictObject({ id: z.string().check(z.minLength(1)), observedAtMs: Time })),
}));
export const ProviderAccountUsageDaySummaryContentV1Schema = lazyZodSchema(() => z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('plain'), v: z.union([PackedProviderAccountUsageDaySummaryV1Schema, ProviderAccountUsageDaySummaryV1Schema]) }),
  z.strictObject({ t: z.literal('encrypted'), c: z.string().check(z.minLength(1)) }),
]));
export const StoredProviderAccountUsageDaySummaryV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), coverage: ProviderAccountUsageDaySummaryCoverageV1Schema, content: ProviderAccountUsageDaySummaryContentV1Schema,
  clockBoundsVersion: z.optional(z.literal(1)),
  encoding: z.optional(z.literal(PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_ENCODING)),
}));
export type StoredProviderAccountUsageDaySummaryV1 = z.infer<typeof StoredProviderAccountUsageDaySummaryV1Schema>;
export const ProviderAccountUsageDaySummaryReadV1Schema = lazyZodSchema(() => z.strictObject({
  recordId: ProviderAccountUsageRecordIdSchema,
  /** Omit only for all-days coverage; no client-selected timestamp ceiling. */
  range: z.optional(z.strictObject({ startAtMs: Time, endAtMs: Time }).check(z.refine(value => value.endAtMs > value.startAtMs))),
  includeMissingDays: z.optional(z.boolean()),
  /** Return all selected envelopes with pending coverage, without producer predecessor bodies. */
  includeCoverage: z.optional(z.boolean()),
  requireClockBounds: z.optional(z.boolean()),
  requireCompact: z.optional(z.boolean()),
}).check(z.refine(value => value.range !== undefined || value.includeCoverage === true)));
export const ProviderAccountUsageDaySummaryResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  summaries: z.array(z.strictObject({ dayStartAtMs: Day, payload: StoredProviderAccountUsageDaySummaryV1Schema })),
  missingDays: z.array(z.strictObject({ dayStartAtMs: Day, coverage: ProviderAccountUsageDaySummaryCoverageV1Schema,
    /** Selected only to rewrite the encoding, with no pending observations. */
    rewriteOnly: z.optional(z.literal(true)),
    precedingSummary: z.optional(z.strictObject({ dayStartAtMs: Day, payload: StoredProviderAccountUsageDaySummaryV1Schema })) })),
})));
export const ProviderAccountUsageSessionTeamQuotaQueryV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: asProtocolZod(SessionIdSchema),
  initiatorMachineId: ProviderBrokerQuotaOpenRequestV4Schema.shape.initiatorMachineId,
}));
export type ProviderAccountUsageSessionTeamQuotaQueryV1 = z.infer<typeof ProviderAccountUsageSessionTeamQuotaQueryV1Schema>;

export const ProviderAccountUsageDaySummaryBatchReadV1Schema = lazyZodSchema(() => z.strictObject({
  queries: z.array(z.union([
    z.strictObject({ recordId: ProviderAccountUsageRecordIdSchema, range: ProviderAccountUsageDaySummaryReadV1Schema.shape.range,
      includeCoverage: z.literal(true), projection: z.optional(ProviderAccountUsagePageProjectionDemandV1Schema),
      maintenance: z.optional(z.literal(true)) }).check(z.refine(query => !query.maintenance || (query.range !== undefined && !query.projection))),
    z.strictObject({ source: QualifiedConnectedServiceUsageSourceV4Schema, range: ProviderAccountUsageDaySummaryReadV1Schema.shape.range,
      includeCurrent: z.optional(z.literal(true)), includeCoverage: z.optional(z.literal(true)),
      projection: z.optional(ProviderAccountUsagePageProjectionDemandV1Schema),
    }).check(z.refine(query => query.includeCoverage === true || (query.includeCurrent === true && !query.projection && !query.range))),
    z.strictObject({ quota: QualifiedConnectedAccountQuotaQueryV4Schema }),
    z.strictObject({ teamQuota: ProviderBrokerQuotaOpenRequestV4Schema }),
    z.strictObject({ teamQuotaForSession: ProviderAccountUsageSessionTeamQuotaQueryV1Schema }),
  ])).check(z.minLength(1)),
}));
const batchIndex = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));
const teamQuotaFreshness = lazyZodSchema(() => z.string().check(z.refine(value => parseBrokerQuotaFreshnessHeader(value) !== undefined)));
const teamQuotaOpenResponse = lazyZodSchema(() => z.union([
  ProviderBrokerQuotaOpenResponseV4Schema,
  z.strictObject({ ok: z.literal(false), reasonCode: z.enum(['feature_disabled', 'present_user_required']) }),
]));
export const ProviderAccountUsageSessionTeamQuotaSelectionV1Schema = lazyZodSchema(() => z.strictObject({
  resourceId: ProviderBrokerQuotaOpenRequestV4Schema.shape.resourceId,
  service: asProtocolZod(ConnectedAccountServiceIdentityV1Schema),
}));
export type ProviderAccountUsageSessionTeamQuotaSelectionV1 = z.infer<typeof ProviderAccountUsageSessionTeamQuotaSelectionV1Schema>;
export const ProviderAccountUsageSessionTeamQuotaOpenResponseV1Schema = lazyZodSchema(() => z.union([
  teamQuotaOpenResponse,
  z.strictObject({ ok: z.literal(false), reasonCode: z.literal('not_bound') }),
]));
export type ProviderAccountUsageSessionTeamQuotaOpenResponseV1 = z.infer<typeof ProviderAccountUsageSessionTeamQuotaOpenResponseV1Schema>;

export const ProviderAccountUsageDaySummaryBatchFrameV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ index: batchIndex, kind: z.literal('source'), value: z.union([
    QualifiedConnectedServiceUsageSourceResolutionV4Schema, QualifiedProviderAccountUsageOwnershipErrorV4Schema, z.null(),
  ]) }),
  z.strictObject({ index: batchIndex, kind: z.literal('record'), value: z.union([
    z.strictObject({ status: z.literal('resolved'), body: QualifiedProviderAccountUsageRecordResponseV4Schema }),
    z.strictObject({ status: z.enum(['not_found', 'storage_mode_mismatch']) }),
  ]) }),
  z.strictObject({ index: batchIndex, kind: z.literal('summary'), value: z.union([
    z.strictObject({ status: z.literal('resolved'),
      summaries: z.array(z.strictObject({ dayStartAtMs: Day, content: ProviderAccountUsageDaySummaryContentV1Schema,
        coverage: ProviderAccountUsageDaySummaryCoverageV1Schema })),
      missingDays: z.array(z.strictObject({ dayStartAtMs: Day, coverage: ProviderAccountUsageDaySummaryCoverageV1Schema })),
      maintenance: z.optional(ProviderAccountUsageDaySummaryResponseV1Schema) }),
    z.strictObject({ status: z.enum(['not_found', 'storage_mode_mismatch']) }),
  ]) }),
  z.strictObject({ index: batchIndex, kind: z.literal('projection'), value: z.union([
    z.strictObject({ status: z.literal('resolved'), body: ProviderAccountUsagePageProjectionReadV1Schema, etag: z.nullable(z.string()) }),
    z.strictObject({ status: z.enum(['not_found', 'storage_mode_mismatch']) }),
  ]) }),
  z.strictObject({ index: batchIndex, kind: z.literal('quota'), value: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal(200), body: QualifiedConnectedAccountQuotaResponseV4Schema }),
    z.strictObject({ status: z.literal(404), body: QualifiedConnectedAccountQuotaNotFoundV4Schema }),
    z.strictObject({ status: z.literal(409), body: QualifiedProviderAccountUsageReadFailureV4Schema }),
  ]) }),
  z.strictObject({ index: batchIndex, kind: z.literal('team_quota'), value: teamQuotaOpenResponse, freshness: z.optional(teamQuotaFreshness) }),
  z.strictObject({ index: batchIndex, kind: z.literal('team_quota_for_session'), value: ProviderAccountUsageSessionTeamQuotaOpenResponseV1Schema,
    freshness: z.optional(teamQuotaFreshness), selection: z.optional(ProviderAccountUsageSessionTeamQuotaSelectionV1Schema),
  }).check(z.refine(({ value, selection }) => Boolean(selection) === (value.ok || value.reasonCode === 'machine_required'))),
  z.strictObject({ index: batchIndex, kind: z.literal('read_failed') }),
]));
export type ProviderAccountUsageDaySummaryBatchFrameV1 = z.infer<typeof ProviderAccountUsageDaySummaryBatchFrameV1Schema>;
export type ProviderAccountUsageDaySummaryBatchQueryV1 = z.infer<typeof ProviderAccountUsageDaySummaryBatchReadV1Schema>['queries'][number];
export const ProviderAccountUsageDaySummaryWriteV1Schema = lazyZodSchema(() => z.strictObject({
  recordId: ProviderAccountUsageRecordIdSchema, dayStartAtMs: Day, payload: StoredProviderAccountUsageDaySummaryV1Schema,
  /** Omit for a new day. A replacement must identify the retained summary it opened. */
  baseSummaryDigest: z.optional(z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u))),
}));

export function computeProviderAccountUsageDaySummaryBasisDigest(payload: StoredProviderAccountUsageDaySummaryV1): string {
  // Pruning changes exact coverage independently of the retained summary body.
  return computeCanonicalDomainSeparatedDigest('provider-account-usage-day-summary-basis-v1', [
    createCanonicalJsonSigningInput([payload.content, payload.clockBoundsVersion ?? null, payload.encoding ?? null]),
  ]);
}

export function sealProviderAccountUsageDaySummaryV1(input: Readonly<{ summary: ProviderAccountUsageDaySummaryV1; material: AccountScopedContentCryptoMaterial; writePolicy: AdmittedAccountWritePolicy; randomBytes: (length: number) => Uint8Array }>) {
  return { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy: input.writePolicy, kind: 'provider_account_usage_day_summary', material: input.material,
    payload: packProviderAccountUsageDaySummaryV1(ProviderAccountUsageDaySummaryV1Schema.parse(input.summary)), randomBytes: input.randomBytes }) };
}
export function openProviderAccountUsageDaySummaryV1(input: Readonly<{ recordId: string; dayStartAtMs: number; accountMode: 'plain' | 'e2ee';
  material?: AccountScopedContentCryptoMaterial; predecessorHistory?: RecoverySelectedResealHistory | null; content: z.infer<typeof ProviderAccountUsageDaySummaryContentV1Schema> }>): ProviderAccountUsageDaySummaryV1 {
  if ((input.accountMode === 'plain') !== (input.content.t === 'plain')) throw new Error('provider_account_usage_summary_mode_mismatch');
  const opened = input.content.t === 'plain' ? input.content.v : input.material
    ? openAccountScopedBlobCiphertext({ kind: 'provider_account_usage_day_summary', material: input.material,
      predecessorHistory: input.predecessorHistory, ciphertext: input.content.c })?.value : null;
  if (input.content.t === 'encrypted' && opened == null) {
    throw new ProviderAccountUsageReadErrorV1('provider_account_usage_content_unavailable',
      input.content.t === 'encrypted' && isAccountScopedBlobCiphertextForKind({ kind: 'provider_account_usage_day_summary', ciphertext: input.content.c }));
  }
  const packed = PackedProviderAccountUsageDaySummaryV1Schema.safeParse(opened);
  const summary = packed.success ? packed.data : ProviderAccountUsageDaySummaryV1Schema.parse(opened);
  if (!matchesProviderAccountUsageDaySummaryIdentityV1(summary, input)) throw new Error('provider_account_usage_summary_identity_mismatch');
  return 'encoding' in summary ? unpackProviderAccountUsageDaySummaryV1(summary) : summary;
}
