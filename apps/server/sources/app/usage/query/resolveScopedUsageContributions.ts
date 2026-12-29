import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import {
    readUsageAccountingMetadata,
    UsageNativeAccountingSubjectSchema,
    type UsageAccountingCoverageReason,
    type UsageAccountingMetadata,
    type UsageAnalyticsContribution,
    type UsageAnalyticsQueryRequest,
    type UsageAnalyticsSourceContext,
    type UsageAnalyticsTokens,
    type UsageNativeAccountingSubject,
    type UsageObservationCost,
    type UsageObservationTokens,
} from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { joinedUsageContributions, JoinedUsageContributions } from '@happier-dev/protocol/usage/usageJoinedContributions';
import type { ScopedUsageAccountingEvidence, ScopedUsageEvidenceRow } from './scopedUsageEventRow';

import type { UsageSessionMembership } from './usageQueryFilters';
import { applyReleasedUsageCarryovers, foldReleasedUsageContributions, foldScopedUsageContributions, foldScopedUsageContributionsSteps, type ReleasedUsageCarryover } from "./scopedUsageContributionFold";
import { usageRowCountedRecords } from '../usageSum';
import { canMatchUsageFilters } from './usageQueryFilters';
import { isScopedUsageTurnDelta } from './scopedUsageEventRow';
import { addUsageTokens, createEmptyUsageTokens, subtractUsageTokens } from '../usageMetrics';

const nativeSubjectReadSchema = createStoredReadSchema(UsageNativeAccountingSubjectSchema);
const EMPTY_ACCOUNTING_EVIDENCE: ScopedUsageAccountingEvidence = Object.freeze({
    accounting: null,
    subject: null,
});
const memoizedAccountingEvidence = new WeakMap<object, Readonly<{ metadata: unknown; evidence: ScopedUsageAccountingEvidence }>>();

function parseUsageMetadataFast(value: unknown): Record<string, unknown> | null {
    if (value == null) return null;
    if (typeof value === 'string') {
        if (!value.includes('usageAccounting') && !value.includes('accountingSubject')) return null;
        try {
            const parsed: unknown = JSON.parse(value);
            return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
                ? parsed as Record<string, unknown>
                : null;
        } catch {
            return null;
        }
    }
    if (typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function readRowAccountingEvidence(
    row: Pick<ScopedUsageEventRow, 'metadata' | 'accountingEvidence'>,
): ScopedUsageAccountingEvidence {
    if (row.accountingEvidence) return row.accountingEvidence;
    const cached = memoizedAccountingEvidence.get(row);
    if (cached && cached.metadata === row.metadata) return cached.evidence;
    const metadataObj = parseUsageMetadataFast(row.metadata);
    if (metadataObj === null) {
        memoizedAccountingEvidence.set(row, { metadata: row.metadata, evidence: EMPTY_ACCOUNTING_EVIDENCE });
        return EMPTY_ACCOUNTING_EVIDENCE;
    }
    const rawAccounting = metadataObj.usageAccounting;
    const rawSubject = metadataObj.accountingSubject;
    const hasAccountingObj = rawAccounting !== null && typeof rawAccounting === 'object' && !Array.isArray(rawAccounting);
    const hasSubjectObj = rawSubject !== null && typeof rawSubject === 'object' && !Array.isArray(rawSubject);
    if (!hasAccountingObj && !hasSubjectObj) {
        memoizedAccountingEvidence.set(row, { metadata: row.metadata, evidence: EMPTY_ACCOUNTING_EVIDENCE });
        return EMPTY_ACCOUNTING_EVIDENCE;
    }
    const accounting = hasAccountingObj ? readUsageAccountingMetadata(metadataObj) : null;
    let subject: UsageNativeAccountingSubject | null = null;
    if (hasSubjectObj) {
        const parsed = nativeSubjectReadSchema.safeParse(rawSubject);
        if (parsed.success) subject = parsed.data;
    }
    const evidence: ScopedUsageAccountingEvidence = accounting === null && subject === null
        ? EMPTY_ACCOUNTING_EVIDENCE
        : { accounting, subject };
    memoizedAccountingEvidence.set(row, { metadata: row.metadata, evidence });
    return evidence;
}

function encodeSubjectKeyPart(value: string | null): string {
    if (value === null) return '\x01';
    if (value.indexOf('\x00') === -1 && value.indexOf('\x01') === -1) return value;
    return `\x01s${value.replaceAll('\x01', '\x01\x02').replaceAll('\x00', '\x01\x03')}`;
}

function usageAccountingSubjectKeyFromEvidence(
    row: Pick<ScopedUsageEventRow, 'id' | 'sessionId' | 'agentId' | 'machineId'>,
    evidence: ScopedUsageAccountingEvidence,
): string {
    const { accounting, subject } = evidence;
    if (accounting?.nativeSessionKey) {
        return `ns\x00${encodeSubjectKeyPart(accounting.nativeSessionKey)}`;
    }
    if (subject) {
        return `n5\x00${encodeSubjectKeyPart(subject.machineId)}\x00${encodeSubjectKeyPart(subject.agent.pluginId)}\x00${encodeSubjectKeyPart(subject.agent.localId)}\x00${encodeSubjectKeyPart(subject.sourceRootKey)}\x00${encodeSubjectKeyPart(subject.nativeSessionKey)}`;
    }
    const nativeSessionId = accounting?.nativeSessionId;
    if (nativeSessionId) {
        return `n3\x00${encodeSubjectKeyPart(row.machineId ?? null)}\x00${encodeSubjectKeyPart(row.agentId)}\x00${encodeSubjectKeyPart(nativeSessionId)}`;
    }
    if (row.sessionId) {
        return `s\x00${encodeSubjectKeyPart(row.sessionId)}\x00${encodeSubjectKeyPart(row.agentId)}`;
    }
    return `u\x00${encodeSubjectKeyPart(row.id)}`;
}

export interface ScopedUsageEventRow {
    id: string;
    sessionId: string | null;
    observedAt: Date;
    createdAt: Date;
    agentId: string | null;
    backendMode: string | null;
    modelId: string | null;
    projectKey: string | null;
    workspaceId: string | null;
    machineId?: string | null;
    source: string | null;
    scope: string;
    isCumulative: boolean;
    turnId: string | null;
    externalKey?: string | null;
    requestCount?: number;
    teamCredentialResourceId?: string | null;
    teamCredentialActorAccountId?: string | null;
    teamCredentialExternalApiKeyId?: string | null;
    teamCredentialSourceCredentialId?: string | null;
    brokerMachineId?: string | null;
    credentialDeliveryMode?: string | null;
    metadata?: unknown;
    accountingEvidence?: ScopedUsageAccountingEvidence;
    contextUsedTokens: number | null;
    contextWindowTokens: number | null;
    /** The retained report shape is identified without opening its thread ID. */
    releasedCodexReport?: true;
    tokens: UsageObservationTokens;
    cost: UsageObservationCost;
    contributingEventIds?: readonly string[];
}

export type UsageContributionProviderAttribution = Pick<UsageAnalyticsContribution,
    'providerId' | 'providerConnectionId' | 'providerAttribution' | 'providerSource' | 'connectedAccount'>;

export interface ScopedUsageContribution extends ScopedUsageEventRow {
    tokens: UsageAnalyticsTokens;
    contributingEventIds: readonly string[];
    /** The input event that produced a synthetic contribution ID. */
    originEventId?: string;
    /** Its tokens or cost only settle messages that this Session already counted. */
    repeatsCountedUsage?: true;
    coverageReasons?: readonly UsageAccountingCoverageReason[];
    /** The recorded activity of a joined row, whose own events are not listed. */
    eventCount?: number;
    [joinedUsageContributions]?: JoinedUsageContributions & Readonly<{
        attribution: UsageContributionProviderAttribution;
    }>;
}

/** Recorded activity. A total that repeats counted messages is evidence for them, not more work. */
export function usageContributionEventCount(row: Pick<ScopedUsageContribution, 'contributingEventIds' | 'repeatsCountedUsage' | 'metadata' | 'eventCount'>): number {
    return row.eventCount ?? (row.repeatsCountedUsage ? 0 : row.contributingEventIds.length * usageRowCountedRecords(row));
}

export interface ResolvedScopedUsageContributions {
    totalContributions: ScopedUsageContribution[];
    bucketAttributions: ScopedUsageContribution[];
    coverageReasons: UsageAccountingCoverageReason[];
    reconciledEvidenceIds?: ReadonlySet<string>;
}

/** Eligibility and global order decided from complete, inexpensive replay evidence. */
export interface ScopedUsageReplayContext {
    selectedEventIds: ReadonlySet<string>;
    ranks: ReadonlyMap<string, number>;
    subjects: ReadonlyMap<string, string>;
}

type ScopedUsageReplayEvidence = Pick<ScopedUsageEventRow,
    'id' | 'sessionId' | 'agentId' | 'machineId' | 'metadata' | 'accountingEvidence'
    | 'source' | 'observedAt' | 'createdAt' | 'releasedCodexReport'>;

/** Read-owned identity/order facts; unchanged sources need no monetary or metadata body. */
export interface ScopedUsageReplayFact {
    id: string;
    sessionId: string | null;
    source: string | null;
    observedAtMs: number;
    createdAtMs: number;
    subjectKey: string;
    releasedCodexReport?: true;
    runtimeEventOrder?: UsageAccountingMetadata['runtimeEventOrder'];
}

export function toScopedUsageReplayFact(row: ScopedUsageReplayEvidence): ScopedUsageReplayFact {
    const evidence = readRowAccountingEvidence(row);
    const { accounting } = evidence;
    return { id: row.id, sessionId: row.sessionId, source: row.source,
        observedAtMs: row.observedAt.getTime(), createdAtMs: row.createdAt.getTime(),
        subjectKey: usageAccountingSubjectKeyFromEvidence(row, evidence),
        ...(row.releasedCodexReport ? { releasedCodexReport: true } : {}),
        ...(accounting?.path === 'runtime' && accounting.runtimeEventOrder
            ? { runtimeEventOrder: accounting.runtimeEventOrder } : {}) };
}

/** Capture path is not execution placement: admitted native replay may belong to a real Session. */
export function resolveUsageContributionSourceContext(row: Pick<ScopedUsageEventRow, "metadata" | "sessionId" | "accountingEvidence">): UsageAnalyticsSourceContext {
    const { accounting, subject } = readRowAccountingEvidence(row);
    const path = accounting?.path ?? "unknown";
    const execution = path === "runtime" && row.sessionId ? "happier"
        : path === "native" && subject && subject.linkedSessionId === row.sessionId && row.sessionId ? "happier"
        : path === "native" && subject && !subject.linkedSessionId && !row.sessionId ? "outside"
        : "unknown";
    return { path, execution };
}

export type ScopedUsageSubjectIdentity = readonly ['native-stream', string]
    | readonly ['native', string, string, string, string, string]
    | readonly ['session', string, string | null]
    | readonly ['native', string | null, string | null, string]
    | readonly ['unidentified', string];

export function usageAccountingSubjectIdentity(row: Pick<ScopedUsageEventRow,
    'id' | 'sessionId' | 'agentId' | 'machineId' | 'metadata' | 'accountingEvidence'>): ScopedUsageSubjectIdentity {
    // A witnessed native subject owns accounting across live and collector
    // rows; the real Session remains attribution on the selected contribution.
    const { accounting, subject } = readRowAccountingEvidence(row);
    if (accounting?.nativeSessionKey) return ['native-stream', accounting.nativeSessionKey];
    if (subject) {
        const native = subject;
        return ["native", native.machineId, native.agent.pluginId, native.agent.localId,
            native.sourceRootKey, native.nativeSessionKey];
    }
    const nativeSessionId = accounting?.nativeSessionId;
    // Child native Sessions can share the parent's Happier Session attribution;
    // their witnessed native counter identity must remain independent.
    if (nativeSessionId) return ["native", row.machineId ?? null, row.agentId, nativeSessionId];
    if (row.sessionId) return ["session", row.sessionId, row.agentId];
    // Admission owns native identity. A missing subject cannot merge every
    // nullable Session row into one counter stream.
    return ["unidentified", row.id];
}

export function usageAccountingSubjectKey(row: Parameters<typeof usageAccountingSubjectIdentity>[0]): string {
    return usageAccountingSubjectKeyFromEvidence(row, readRowAccountingEvidence(row));
}

type ScopedUsageReplayOrderRow = ScopedUsageReplayEvidence | ScopedUsageReplayFact;

function observedAtMs(row: ScopedUsageReplayOrderRow): number {
    return 'observedAtMs' in row ? row.observedAtMs : row.observedAt.getTime();
}

function createdAtMs(row: ScopedUsageReplayOrderRow): number {
    return 'createdAtMs' in row ? row.createdAtMs : row.createdAt.getTime();
}

function compareChronologically(left: ScopedUsageReplayOrderRow, right: ScopedUsageReplayOrderRow): number {
    const observedDifference = observedAtMs(left) - observedAtMs(right);
    if (observedDifference !== 0) return observedDifference;
    const createdDifference = createdAtMs(left) - createdAtMs(right);
    if (createdDifference !== 0) return createdDifference;
    return left.id.localeCompare(right.id);
}

export function orderRuntimeObservations<Row extends ScopedUsageReplayOrderRow>(
    rows: readonly Row[], reordered?: (row: Row, position: Row) => void,
): Row[] {
    const count = rows.length;
    if (count <= 1) return [...rows];

    // Fast path for already-ordered DB streams: one linear scan verifies
    // chronological order and detects equal timestamps without allocating sort wrappers.
    let alreadySorted = true;
    let hasEqualTimestamp = false;
    const first = rows[0]!;
    let prevObs = observedAtMs(first);
    let prevCrt = createdAtMs(first);
    let prevId = first.id;
    for (let i = 1; i < count; i += 1) {
        const row = rows[i]!;
        const obs = observedAtMs(row);
        if (obs > prevObs) {
            prevObs = obs;
            prevCrt = createdAtMs(row);
            prevId = row.id;
            continue;
        }
        if (obs < prevObs) {
            alreadySorted = false;
            break;
        }
        hasEqualTimestamp = true;
        const crt = createdAtMs(row);
        if (crt < prevCrt || (crt === prevCrt && prevId.localeCompare(row.id) > 0)) {
            alreadySorted = false;
            break;
        }
        prevCrt = crt;
        prevId = row.id;
    }

    let ordered: Row[];
    let obsTimestamps: number[] | undefined;
    if (alreadySorted) {
        ordered = [...rows];
        if (!hasEqualTimestamp) return ordered;
    } else {
        const entries = new Array<{ row: Row; obs: number; crt: number }>(count);
        for (let i = 0; i < count; i += 1) {
            const row = rows[i]!;
            entries[i] = { row, obs: observedAtMs(row), crt: createdAtMs(row) };
        }
        entries.sort((left, right) => {
            const obsDiff = left.obs - right.obs;
            if (obsDiff !== 0) return obsDiff;
            const crtDiff = left.crt - right.crt;
            if (crtDiff !== 0) return crtDiff;
            return left.row.id.localeCompare(right.row.id);
        });
        ordered = new Array<Row>(count);
        obsTimestamps = new Array<number>(count);
        for (let i = 0; i < count; i += 1) {
            const entry = entries[i]!;
            ordered[i] = entry.row;
            obsTimestamps[i] = entry.obs;
        }
    }

    for (let start = 0; start < count;) {
        const timestamp = obsTimestamps ? obsTimestamps[start]! : observedAtMs(ordered[start]!);
        let end = start + 1;
        while (end < count && (obsTimestamps ? obsTimestamps[end]! : observedAtMs(ordered[end]!)) === timestamp) end++;
        if (end === start + 1) {
            start = end;
            continue;
        }
        let streams: Map<string, { slots: number[]; rows: Array<{ row: Row; sequence: number }> }> | undefined;
        for (let index = start; index < end; index++) {
            const row = ordered[index]!;
            const accounting = 'observedAtMs' in row ? undefined : row.accountingEvidence?.accounting;
            const order = 'observedAtMs' in row ? row.runtimeEventOrder
                : accounting?.path === 'runtime' ? accounting.runtimeEventOrder : undefined;
            if (!order) continue;
            streams ??= new Map();
            const stream = streams.get(order.runtimeIncarnationId) ?? { slots: [], rows: [] };
            stream.slots.push(index);
            stream.rows.push({ row, sequence: order.sequence });
            streams.set(order.runtimeIncarnationId, stream);
        }
        if (streams) for (const stream of streams.values()) {
            stream.rows.sort((left, right) => left.sequence - right.sequence || compareChronologically(left.row, right.row));
            stream.slots.forEach((slot, index) => {
                const row = stream.rows[index]!.row;
                const position = ordered[slot]!;
                if (row !== position) reordered?.(row, position);
                ordered[slot] = row;
            });
        }
        start = end;
    }
    return ordered;
}

function rankRuntimeObservations<Row extends ScopedUsageReplayOrderRow>(rows: readonly Row[],
    reordered?: (row: Row, position: Row) => void): Map<string, number> {
    const ranks = new Map<string, number>();
    const ordered = orderRuntimeObservations(rows, reordered);
    for (let index = 0; index < ordered.length; index++) ranks.set(ordered[index]!.id, index);
    return ranks;
}

const subjectKeysSymbol = Symbol('scoped-usage-replay-subject-keys');
type ReplayBasisWithKeys = Readonly<{
    eligible: readonly (ScopedUsageEvidenceRow | ScopedUsageReplayFact)[];
    subjects: Map<string, string>;
    ranks: Map<string, number>;
    [subjectKeysSymbol]?: readonly string[];
}>;

export function prepareScopedUsageReplayBasis(rows: readonly (ScopedUsageEvidenceRow | ScopedUsageReplayFact)[]) {
    const steps = prepareScopedUsageReplayBasisSteps(rows, () => false);
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value;
}

/** Admission and chronological ranks depend on the captured historical scope. */
export function* prepareScopedUsageReplayBasisSteps(rows: readonly (ScopedUsageEvidenceRow | ScopedUsageReplayFact)[],
    shouldYield: () => boolean): Generator<void, ReplayBasisWithKeys, void> {
    const subjects = new Map<string, string>();
    const subjectKeys = new Array<string>(rows.length);
    for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i]!;
        const key = 'subjectKey' in row ? row.subjectKey : usageAccountingSubjectKey(row);
        subjects.set(row.id, key);
        subjectKeys[i] = key;
        if (shouldYield()) yield;
    }
    const basis: ReplayBasisWithKeys = { eligible: rows, subjects, ranks: rankRuntimeObservations(rows), [subjectKeysSymbol]: subjectKeys };
    return basis;
}

export function selectScopedUsageReplayContext(basis: ReturnType<typeof prepareScopedUsageReplayBasis>,
    startMs?: number, filters?: UsageAnalyticsQueryRequest['filters']): ScopedUsageReplayContext {
    const steps = selectScopedUsageReplayContextSteps(basis, startMs, filters, () => false);
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value;
}

export function* selectScopedUsageReplayContextSteps(basis: ReplayBasisWithKeys, startMs: number | undefined,
    filters: UsageAnalyticsQueryRequest['filters'], shouldYield: () => boolean): Generator<void, ScopedUsageReplayContext, void> {
    const { eligible, ranks, subjects } = basis;
    const subjectKeys = basis[subjectKeysSymbol];
    const selectedSubjects = new Set<string>();
    let legacyRowIndices: number[] | undefined;
    const count = eligible.length;
    for (let i = 0; i < count; i += 1) {
        const row = eligible[i]!;
        const subjectKey = subjectKeys ? subjectKeys[i]! : subjects.get(row.id)!;
        if ((startMs === undefined || observedAtMs(row) >= startMs)
            && (filters === undefined || 'subjectKey' in row || canMatchUsageFilters(row, filters))) {
            selectedSubjects.add(subjectKey);
        }
        if (row.source === 'legacy_usage_report' && row.sessionId) {
            (legacyRowIndices ??= []).push(i);
        }
        if (shouldYield()) yield;
    }
    // A report needs linked history up to its observation. A continuation can also need a report from before the window.
    if (legacyRowIndices) {
        const legacySessions = new Set<string>();
        for (const i of legacyRowIndices) {
            const row = eligible[i]!;
            const subjectKey = subjectKeys ? subjectKeys[i]! : subjects.get(row.id)!;
            if (selectedSubjects.has(subjectKey)) legacySessions.add(row.sessionId!);
        }
        const codexSessions = new Set(legacyRowIndices.flatMap(i => {
            const row = eligible[i]!;
            return row.releasedCodexReport ? [row.sessionId!] : [];
        }));
        if (codexSessions.size) {
            for (let i = 0; i < count; i += 1) {
                const row = eligible[i]!;
                if (row.sessionId && codexSessions.has(row.sessionId)
                    && selectedSubjects.has(subjectKeys ? subjectKeys[i]! : subjects.get(row.id)!)) {
                    legacySessions.add(row.sessionId);
                }
                if (shouldYield()) yield;
            }
        }
        if (legacySessions.size) {
            for (let i = 0; i < count; i += 1) {
                const row = eligible[i]!;
                if (row.sessionId && legacySessions.has(row.sessionId)) {
                    selectedSubjects.add(subjectKeys ? subjectKeys[i]! : subjects.get(row.id)!);
                }
            }
        }
    }
    const selectedEventIds = new Set<string>();
    for (let i = 0; i < count; i += 1) {
        const row = eligible[i]!;
        const subjectKey = subjectKeys ? subjectKeys[i]! : subjects.get(row.id)!;
        if (selectedSubjects.has(subjectKey)) selectedEventIds.add(row.id);
        if (shouldYield()) yield;
    }
    return { selectedEventIds, ranks, subjects };
}

/** A contribution retains its originating event's time; only its subject's history can change its fold. */
export function prepareScopedUsageReplayContext(rows: readonly ScopedUsageReplayFact[],
    range?: Readonly<{ startMs?: number; endMs?: number }>): ScopedUsageReplayContext;
export function prepareScopedUsageReplayContext(rows: readonly ScopedUsageEvidenceRow[],
    range?: Readonly<{ startMs?: number; endMs?: number }>, filters?: UsageAnalyticsQueryRequest['filters']): ScopedUsageReplayContext;
export function prepareScopedUsageReplayContext(rows: readonly (ScopedUsageEvidenceRow | ScopedUsageReplayFact)[],
    range?: Readonly<{ startMs?: number; endMs?: number }>, filters?: UsageAnalyticsQueryRequest['filters']): ScopedUsageReplayContext {
    const endMs = range?.endMs;
    const beforeEnd = endMs === undefined ? rows : rows.filter(row => observedAtMs(row) < endMs);
    return selectScopedUsageReplayContext(prepareScopedUsageReplayBasis(beforeEnd), range?.startMs, filters);
}

function isCodexRunningReading(row: ScopedUsageEventRow): boolean {
    if (row.source !== 'codex-app-server-token-usage' || !row.isCumulative || row.tokens.total === null) return false;
    const { accounting } = readRowAccountingEvidence(row);
    return accounting?.path === 'runtime' && Boolean(accounting.nativeSessionKey);
}

export function resolveReleasedUsageContributions(legacy: readonly ScopedUsageEventRow[],
    linkedModern: readonly ScopedUsageEventRow[], ranks: Map<string, number>) {
    let cutoff = -Infinity;
    for (const row of legacy) cutoff = Math.max(cutoff, row.observedAt.getTime());
    const reports = orderRuntimeObservations(legacy.filter(row => row.releasedCodexReport && (row.tokens.total ?? 0) > 0))
        .sort((left, right) => right.tokens.total! - left.tokens.total!);
    const subjects = new Map<string, ScopedUsageEventRow[]>();
    const eligible = reports.length ? linkedModern : linkedModern.filter(row => row.observedAt.getTime() <= cutoff);
    const ordered = orderRuntimeObservations(eligible);
    const modernRanks = new Map(ordered.map((row, index) => [row.id, index]));
    for (const row of ordered) {
        const key = usageAccountingSubjectKey(row);
        const group = subjects.get(key) ?? [];
        group.push(row);
        subjects.set(key, group);
    }
    const carryovers = new Map<string, ReleasedUsageCarryover>();
    const matchedReports = new Set<string>();
    const modern: ScopedUsageContribution[] = [];
    const continuations = [];
    for (const rows of subjects.values()) {
        const prefix = rows.filter(row => row.observedAt.getTime() <= cutoff);
        const prefixContributions = prefix.length ? foldScopedUsageContributions(prefix, modernRanks).totalContributions : [];
        for (const contribution of prefixContributions) modern.push(contribution);
        if (!reports.length) continue;
        const readingIndex = rows.findIndex(isCodexRunningReading);
        if (readingIndex >= 0) continuations.push({ rows, readingIndex, reading: rows[readingIndex]!, prefixContributions });
    }
    // Readings compete for a report in observation order, regardless of when their earlier history is imported.
    continuations.sort((left, right) => modernRanks.get(left.reading.id)! - modernRanks.get(right.reading.id)!);
    for (const { rows, readingIndex, reading, prefixContributions } of continuations) {
        if (reports.length === matchedReports.size) break;
        const { lastRequest, forked } = readRowAccountingEvidence(reading).accounting!;
        // The thread fold already removes the parent counter from a fork.
        if (forked) continue;
        const replies = rows.slice(0, readingIndex).filter(row =>
            readRowAccountingEvidence(row).accounting?.path === 'runtime' && isScopedUsageTurnDelta(row));
        const latestOwn = replies.length
            ? foldScopedUsageContributions(replies, modernRanks).totalContributions.reduce((sum, row) => addUsageTokens(sum, row.tokens), createEmptyUsageTokens())
            : lastRequest;
        if (!latestOwn || latestOwn.total == null) continue;
        const earlier = subtractUsageTokens(reading.tokens, latestOwn);
        const report = reports.find(row => !matchedReports.has(row.id) && row.observedAt < reading.observedAt
            && row.tokens.total! <= (earlier.total ?? 0));
        if (!report) continue;
        matchedReports.add(report.id);
        // A linked import can already have contributed part of the old history on this same subject.
        const alreadyCounted = prefixContributions.filter(row => row.observedAt <= report.observedAt)
            .reduce((sum, row) => addUsageTokens(sum, row.tokens), createEmptyUsageTokens());
        const complete = earlier.total === report.tokens.total;
        // A report covering the entire earlier total replaces those earlier facets. For partial overlap,
        // cap each deduction by what the running reading attributes to that earlier part.
        const overlap = complete ? earlier : subtractUsageTokens(report.tokens, subtractUsageTokens(report.tokens, earlier));
        carryovers.set(reading.id, {
            tokens: subtractUsageTokens(overlap, alreadyCounted),
            complete,
            modelId: reading.modelId,
        });
    }
    return {
        reports: foldReleasedUsageContributions(legacy, applyReleasedUsageCarryovers(modern, carryovers), ranks, matchedReports),
        carryovers,
    };
}

export function resolveScopedUsageContributions(
    rows: readonly ScopedUsageEventRow[],
    range?: Readonly<{ startMs?: number; endMs?: number }>,
    replayContext?: ScopedUsageReplayContext,
): ResolvedScopedUsageContributions {
    const steps = resolveScopedUsageContributionsSteps(rows, range, replayContext, () => false);
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value;
}

/** Accounting subjects are independent fold units after global replay order is established. */
export function* resolveScopedUsageContributionsSteps(
    rows: readonly ScopedUsageEventRow[],
    range?: Readonly<{ startMs?: number; endMs?: number }>,
    replayContext?: ScopedUsageReplayContext,
    shouldYield: () => boolean = () => true,
    sessionMembership?: UsageSessionMembership,
    counted?: {
        reordered: (row: ScopedUsageEventRow, position: ScopedUsageEventRow) => void;
    },
): Generator<void, ResolvedScopedUsageContributions, void> {
    // Explicit replay admission selects event IDs before opening their bodies.
    const admitRow = (row: ScopedUsageEventRow): ScopedUsageEventRow =>
        row.accountingEvidence ? row : { ...row, accountingEvidence: readRowAccountingEvidence(row) };
    let eligibleRows: readonly ScopedUsageEventRow[];
    let ranks: Map<string, number>;
    if (replayContext) {
        const rowsById = new Map<string, ScopedUsageEventRow>();
        for (const row of rows) rowsById.set(row.id, row);
        const hydrated: ScopedUsageEventRow[] = [];
        ranks = new Map();
        // Omitted bodies may affect equal-instant order. Read the admitted
        // global ranks, then keep derived contribution ranks local to the fold.
        for (const id of replayContext.selectedEventIds) {
            const row = rowsById.get(id);
            if (!row) continue;
            hydrated.push(admitRow(row));
            ranks.set(id, replayContext.ranks.get(id)!);
            if (shouldYield()) yield;
        }
        eligibleRows = hydrated;
    } else {
        const admitted: ScopedUsageEventRow[] = [];
        for (const row of rows) {
            admitted.push(admitRow(row));
            if (shouldYield()) yield;
        }
        eligibleRows = admitted;
        ranks = rankRuntimeObservations(eligibleRows, counted?.reordered);
    }
    const groups = new Map<string, ScopedUsageEventRow[]>();
    for (const row of eligibleRows) {
        const key = replayContext ? replayContext.subjects.get(row.id)! : usageAccountingSubjectKey(row);
        const group = groups.get(key) ?? [];
        group.push(row);
        groups.set(key, group);
        if (shouldYield()) yield;
    }

    const releasedSessions = new Map<string, { reports: ScopedUsageEventRow[]; modern: ScopedUsageEventRow[] }>();
    for (const row of eligibleRows) {
        if (!row.sessionId || row.source !== 'legacy_usage_report') continue;
        const session = releasedSessions.get(row.sessionId) ?? { reports: [], modern: [] };
        session.reports.push(row);
        releasedSessions.set(row.sessionId, session);
    }
    const reportsBySession = new Map<string, ResolvedScopedUsageContributions>();
    const carryovers = new Map<string, ReleasedUsageCarryover>();
    if (releasedSessions.size) {
        for (const row of eligibleRows) {
            if (row.sessionId && row.source !== 'legacy_usage_report') releasedSessions.get(row.sessionId)?.modern.push(row);
        }
        for (const [sessionId, { reports, modern }] of releasedSessions) {
            const released = resolveReleasedUsageContributions(reports, modern, ranks);
            reportsBySession.set(sessionId, released.reports);
            for (const [id, carryover] of released.carryovers) carryovers.set(id, carryover);
            if (shouldYield()) yield;
        }
    }

    // Every output retains its admitted event's integer rank. Only derived
    // contributions sharing a rank need the existing lexical tie-break.
    const byRank: Array<ScopedUsageContribution | ScopedUsageContribution[]> = [];
    let firstRank = Infinity;
    const coverageReasons = new Set<UsageAccountingCoverageReason>();
    let reconciledEvidenceIds: Set<string> | undefined;
    for (const group of groups.values()) {
        const isReleased = (row: ScopedUsageEventRow) => row.source === 'legacy_usage_report' && row.sessionId !== null;
        const report = group.find(isReleased);
        const others = report ? group.filter(row => !isReleased(row)) : group;
        const modern = others.length ? yield* foldScopedUsageContributionsSteps(others, ranks, shouldYield, sessionMembership, counted !== undefined) : undefined;
        if (modern?.reconciledEvidenceIds) {
            reconciledEvidenceIds ??= new Set();
            for (const id of modern.reconciledEvidenceIds) reconciledEvidenceIds.add(id);
        }
        const reports = report ? reportsBySession.get(report.sessionId!)?.totalContributions ?? [] : [];
        const contributions = modern?.totalContributions ?? [];
        const selected = applyReleasedUsageCarryovers(reports.length ? [...contributions, ...reports] : contributions, carryovers).filter((row) => (
            (range?.startMs === undefined || row.observedAt.getTime() >= range.startMs)
            && (range?.endMs === undefined || row.observedAt.getTime() < range.endMs)
        ));
        for (const row of selected) {
            const rank = ranks.get(row.id)!;
            const earlier = byRank[rank];
            if (!earlier) byRank[rank] = row;
            else if (Array.isArray(earlier)) earlier.push(row);
            else byRank[rank] = [earlier, row];
            firstRank = Math.min(firstRank, rank);
            for (const reason of row.coverageReasons ?? []) coverageReasons.add(reason);
        }
        if (shouldYield()) yield;
    }

    const totalContributions: ScopedUsageContribution[] = [];
    for (let rank = firstRank; rank < byRank.length; rank++) {
        const atRank = byRank[rank];
        if (!atRank) continue;
        if (Array.isArray(atRank)) {
            atRank.sort((left, right) => left.id.localeCompare(right.id));
            for (const row of atRank) totalContributions.push(row);
        } else totalContributions.push(atRank);
    }
    return {
        totalContributions,
        bucketAttributions: totalContributions,
        coverageReasons: [...coverageReasons],
        ...(reconciledEvidenceIds ? { reconciledEvidenceIds } : {}),
    };
}
