import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import type { UsageAccountingMetadata, UsageNativeAccountingSubject, UsageObservationCost } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readUsageAccountingMetadata, readUsageRequestAttribution, UsageNativeAccountingSubjectSchema, UsageObservationCostSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { resolveUsageCostBasis } from '@happier-dev/protocol/usage/usageCostFacts';

import type { ScopedUsageEventRow } from "./resolveScopedUsageContributions";

export interface ScopedUsageAccountingEvidence {
    accounting: UsageAccountingMetadata | null;
    subject: UsageNativeAccountingSubject | null;
}

export function isScopedUsageTurnDelta(row: Pick<ScopedUsageEventRow, 'scope' | 'isCumulative'>): boolean {
    return row.scope === 'turn_delta' && !row.isCumulative;
}

const nativeSubjectReadSchema = createStoredReadSchema(UsageNativeAccountingSubjectSchema);

/** Exclude known Team usage; unknown ownership keeps ordinary Usage reconciliation. */
export function isPublicEligibleUsageRow(row: Pick<ScopedUsageEventRow, 'metadata' | 'teamCredentialResourceId'
    | 'teamCredentialActorAccountId' | 'teamCredentialExternalApiKeyId' | 'teamCredentialSourceCredentialId'>): boolean {
    if (row.teamCredentialResourceId || row.teamCredentialActorAccountId
        || row.teamCredentialExternalApiKeyId || row.teamCredentialSourceCredentialId) return false;
    const attribution = readUsageRequestAttribution(row.metadata);
    return !(attribution?.source.kind === 'native' && attribution.source.accountScope === 'workspace');
}

function readNativeSubject(value: unknown): UsageNativeAccountingSubject | null {
    if (value == null) return null;
    const subject = nativeSubjectReadSchema.safeParse(value);
    return subject.success ? subject.data : null;
}

/** Keep parsed evidence on the row, including the neutral parser's normalized JSON snapshots. */
export function readScopedUsageAccountingEvidence(
    row: Pick<ScopedUsageEventRow, "metadata" | "accountingEvidence">,
): ScopedUsageAccountingEvidence {
    return readScopedUsageAccountingEvidenceWithSubjectReader(row, readNativeSubject);
}

/** Only admitted native and runtime observations can supply an opaque thread key. */
export function readKeyedUsageThread(
    row: Pick<ScopedUsageEventRow, 'metadata' | 'accountingEvidence'>,
): string | undefined {
    const { accounting } = readScopedUsageAccountingEvidence(row);
    return accounting?.path === 'native' || accounting?.path === 'runtime' ? accounting.nativeSessionKey : undefined;
}

function readScopedUsageAccountingEvidenceWithSubjectReader(
    row: Pick<ScopedUsageEventRow, "metadata" | "accountingEvidence">,
    readSubject: typeof readNativeSubject,
): ScopedUsageAccountingEvidence {
    if (row.accountingEvidence) return row.accountingEvidence;
    const metadata = parseUsageEventMetadata(row.metadata);
    const subjectValue = metadata && typeof metadata === "object" && !Array.isArray(metadata)
        ? Reflect.get(metadata, "accountingSubject") : undefined;
    return { accounting: readUsageAccountingMetadata(metadata), subject: readSubject(subjectValue) };
}

function parseUsageEventMetadata(value: unknown): unknown {
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch { return null; }
}

/**
 * The UsageEvent database fields the scoped contribution owner reads. Every
 * caller that loads usage rows for aggregation maps through
 * `toScopedUsageEventRow` so token, cost, and Team-attribution projection
 * cannot drift between personal analytics, resource analytics, and limit
 * evaluation.
 */
export type ScopedUsageEventDbRow = Readonly<{
    id: string;
    sessionId: string | null;
    observedAt: Date;
    createdAt: Date;
    agentId: string | null;
    backendMode: string | null;
    modelId: string | null;
    projectKey: string | null;
    workspaceId: string | null;
    machineId: string | null;
    source: string | null;
    scope: string;
    isCumulative: boolean;
    turnId: string | null;
    externalKey?: string | null;
    requestCount: number;
    teamCredentialResourceId: string | null;
    teamCredentialActorAccountId: string | null;
    teamCredentialExternalApiKeyId: string | null;
    teamCredentialSourceCredentialId: string | null;
    brokerMachineId: string | null;
    credentialDeliveryMode: string | null;
    metadata?: unknown;
    /** Already admitted facts on a captured row shared by one accounting batch. */
    accountingEvidence?: ScopedUsageAccountingEvidence;
    inputTokens: number | null;
    outputTokens: number | null;
    reasoningTokens: number | null;
    cacheReadTokens: number | null;
    cacheWriteTokens: number | null;
    totalTokens: number | null;
    reportedCostUsd: number | null;
    estimatedCostUsd: number | null;
    invoiceCostUsd: number | null;
    billingContext: string | null;
    costSource: string | null;
    currency: string;
    costBreakdown: string | null;
    contextUsedTokens: number | null;
    contextWindowTokens: number | null;
}>;

export const SCOPED_USAGE_EVENT_DB_ROW_SELECT = {
    id: true,
    sessionId: true,
    observedAt: true,
    createdAt: true,
    agentId: true,
    backendMode: true,
    modelId: true,
    projectKey: true,
    workspaceId: true,
    machineId: true,
    source: true,
    scope: true,
    isCumulative: true,
    turnId: true,
    externalKey: true,
    requestCount: true,
    teamCredentialResourceId: true,
    teamCredentialActorAccountId: true,
    teamCredentialExternalApiKeyId: true,
    teamCredentialSourceCredentialId: true,
    brokerMachineId: true,
    credentialDeliveryMode: true,
    metadata: true,
    inputTokens: true,
    outputTokens: true,
    reasoningTokens: true,
    cacheReadTokens: true,
    cacheWriteTokens: true,
    totalTokens: true,
    reportedCostUsd: true,
    estimatedCostUsd: true,
    invoiceCostUsd: true,
    billingContext: true,
    costSource: true,
    currency: true,
    costBreakdown: true,
    contextUsedTokens: true,
    contextWindowTokens: true,
} as const;

type UsageEvidenceField = 'id' | 'sessionId' | 'observedAt' | 'createdAt' | 'agentId' | 'backendMode'
    | 'modelId' | 'projectKey' | 'workspaceId' | 'machineId' | 'source' | 'metadata' | 'scope' | 'isCumulative'
    | 'teamCredentialResourceId' | 'teamCredentialActorAccountId' | 'teamCredentialExternalApiKeyId'
    | 'teamCredentialSourceCredentialId';

export type ScopedUsageEvidenceDbRow = Pick<ScopedUsageEventDbRow, UsageEvidenceField | 'accountingEvidence'>;
export type ScopedUsageEvidenceRow = Pick<ScopedUsageEventRow, UsageEvidenceField | 'releasedCodexReport'>
    & { accountingEvidence: ScopedUsageAccountingEvidence };

function normalizeScopedUsageMetadata(value: unknown, admittedEvidence?: ScopedUsageAccountingEvidence, readSubject = readNativeSubject) {
    const metadata = parseUsageEventMetadata(value);
    const accountingEvidence = admittedEvidence ?? readScopedUsageAccountingEvidenceWithSubjectReader({ metadata }, readSubject);
    const { accounting, subject: accountingSubject } = accountingEvidence;
    // Copy diagnostics without re-reading the already admitted accounting fields.
    let projectedMetadata: Record<string, unknown> | undefined;
    if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
        for (const key in metadata) {
            if (!Object.prototype.hasOwnProperty.call(metadata, key)
                || key === 'usageAccounting' || key === 'accountingSubject') continue;
            (projectedMetadata ??= {})[key] = Reflect.get(metadata, key);
        }
    }
    if (accounting) (projectedMetadata ??= {}).usageAccounting = accounting;
    if (accountingSubject) (projectedMetadata ??= {}).accountingSubject = accountingSubject;
    return { metadata: projectedMetadata, accountingEvidence };
}

type ScopedUsageIdentityFields = Pick<ScopedUsageEvidenceDbRow, 'agentId' | 'metadata' | 'accountingEvidence'>;
type AdmittedScopedUsageIdentityFields = Pick<ScopedUsageEvidenceRow, keyof ScopedUsageIdentityFields>;

function normalizeScopedUsageIdentityFields(row: ScopedUsageIdentityFields, readSubject = readNativeSubject): AdmittedScopedUsageIdentityFields {
    return {
        agentId: row.agentId === null ? null : normalizeBundledAgentRoutingId(row.agentId),
        ...normalizeScopedUsageMetadata(row.metadata, row.accountingEvidence, readSubject),
    };
}

function normalizeScopedUsageEvidenceRow<Row extends ScopedUsageIdentityFields>(
    row: Row, normalizeIdentity = normalizeScopedUsageIdentityFields,
): Omit<Row, keyof ScopedUsageIdentityFields> & AdmittedScopedUsageIdentityFields {
    const { agentId, metadata, accountingEvidence, ...remaining } = row;
    return { ...remaining, ...normalizeIdentity({ agentId, metadata, accountingEvidence }) };
}

/** Normalize historical identity and coverage without token or monetary row bodies. */
export function toScopedUsageEvidenceRow<Row extends ScopedUsageIdentityFields>(row: Row) {
    return normalizeScopedUsageEvidenceRow(row);
}

/** One batch shares admitted native identity while retaining each event's diagnostics and attribution. */
function createScopedUsageIdentityNormalizer() {
    const subjects = new Map<string, UsageNativeAccountingSubject | null>();
    const readSubject: typeof readNativeSubject = value => {
        if (value == null) return null;
        const key = JSON.stringify(value);
        if (key === undefined) return readNativeSubject(value);
        let subject = subjects.get(key);
        if (subject === undefined) {
            subject = readNativeSubject(value);
            subjects.set(key, subject);
        }
        return subject;
    };
    return (row: ScopedUsageIdentityFields) => normalizeScopedUsageIdentityFields(row, readSubject);
}

export function createScopedUsageEvidenceRowNormalizer() {
    const normalizeIdentity = createScopedUsageIdentityNormalizer();
    return <Row extends ScopedUsageIdentityFields>(row: Row) => normalizeScopedUsageEvidenceRow(row, normalizeIdentity);
}

/** Normalize complete events with one request's shared native identity admission. */
export function createScopedUsageEventRowNormalizer(): (row: ScopedUsageEventDbRow) => ScopedUsageEventRow {
    const normalizeIdentity = createScopedUsageIdentityNormalizer();
    return row => toScopedUsageEventRowWithEvidence(row, normalizeIdentity(row));
}

function readCostBreakdown(value: string | null): Record<string, number> | undefined {
    if (!value) return undefined;
    try {
        const parsed: unknown = JSON.parse(value);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
        const entries = Object.entries(parsed).filter(
            (entry): entry is [string, number] =>
                typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] >= 0,
        );
        return entries.length > 0 ? Object.fromEntries(entries) : undefined;
    } catch {
        // Malformed diagnostic metadata does not block usage views.
        return undefined;
    }
}

/**
 * Cost provenance columns are plain strings; the canonical value sets live in
 * the protocol cost contract. Null or non-canonical values degrade to the
 * honest unknown/none sentinels instead of failing a whole usage query or
 * inventing a cost fact.
 */
const billingContexts = new Set(Object.values(
    UsageObservationCostSchema.shape.billingContext._zod.def.innerType._zod.def.entries));
const costSources = new Set(Object.values(
    UsageObservationCostSchema.shape.costSource._zod.def.innerType._zod.def.entries));

function includesStoredEnum<Value extends string>(values: ReadonlySet<Value>, value: string | null): value is Value {
    return value !== null && (values as ReadonlySet<string>).has(value);
}

function readBillingContext(value: string | null): NonNullable<UsageObservationCost["billingContext"]> {
    return includesStoredEnum(billingContexts, value) ? value : "unknown";
}

function readCostSource(value: string | null, cost: UsageObservationCost): NonNullable<UsageObservationCost["costSource"]> {
    // Retained rows predate provenance columns. Positive named monetary columns
    // remain witnessed facts; zero defaults cannot establish a free price.
    const source = value === null ? resolveUsageCostBasis(cost, "auto")?.source ?? "none" : value;
    return includesStoredEnum(costSources, source) ? source : "none";
}

export function toScopedUsageEventRow(row: ScopedUsageEventDbRow): ScopedUsageEventRow {
    return toScopedUsageEventRowWithEvidence(row);
}

/** Captured thin evidence already owns metadata normalization for this row. */
export function toScopedUsageEventRowWithEvidence(row: ScopedUsageEventDbRow, evidence?: AdmittedScopedUsageIdentityFields): ScopedUsageEventRow {
    const { agentId, metadata, accountingEvidence } = evidence ?? normalizeScopedUsageIdentityFields(row);
    const cost: UsageObservationCost = {
        reportedUsd: row.reportedCostUsd,
        estimatedUsd: row.estimatedCostUsd,
        invoiceUsd: row.invoiceCostUsd,
        currency: row.currency,
    };
    return {
        id: row.id,
        sessionId: row.sessionId,
        observedAt: row.observedAt,
        createdAt: row.createdAt,
        agentId,
        backendMode: row.backendMode,
        modelId: row.modelId,
        projectKey: row.projectKey,
        workspaceId: row.workspaceId,
        machineId: row.machineId,
        source: row.source,
        scope: row.scope,
        isCumulative: row.isCumulative,
        turnId: row.turnId,
        externalKey: row.externalKey ?? null,
        requestCount: row.requestCount,
        teamCredentialResourceId: row.teamCredentialResourceId,
        teamCredentialActorAccountId: row.teamCredentialActorAccountId,
        teamCredentialExternalApiKeyId: row.teamCredentialExternalApiKeyId,
        teamCredentialSourceCredentialId: row.teamCredentialSourceCredentialId,
        brokerMachineId: row.brokerMachineId,
        credentialDeliveryMode: row.credentialDeliveryMode,
        metadata,
        accountingEvidence,
        contextUsedTokens: row.contextUsedTokens,
        contextWindowTokens: row.contextWindowTokens,
        tokens: {
            input: row.inputTokens,
            output: row.outputTokens,
            reasoning: row.reasoningTokens,
            cacheRead: row.cacheReadTokens,
            cacheWrite: row.cacheWriteTokens,
            total: row.totalTokens,
        },
        cost: {
            ...cost,
            billingContext: readBillingContext(row.billingContext),
            costSource: readCostSource(row.costSource, cost),
            breakdown: readCostBreakdown(row.costBreakdown),
        },
    };
}
