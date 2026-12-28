import type { UsageAccountingCoverageReason, UsageAnalyticsContribution, UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createUsageAccountingSessionEvidence } from '@happier-dev/protocol/usage/usageAccountingMembership';
import { canonicalUsageModelPriceId } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { readLegacyUsageReportKey } from '../legacyUsageReportSchema';
import { usageRetentionBoundaryScope } from '../usageRetentionBoundary';
import type { UsageAnalyticsSnapshot } from '../usageQueryService';
import { compareUsageContributionOrder, type UsageContributionOrder } from '@happier-dev/protocol/usage/usageJoinedContributions';
import { UsageContributionJoin, withUsageContextOrder } from './joinUsageContributions';
import { projectScopedUsageContribution } from './buildUsageResultProjection';
import { PackedUsageContributions } from './packedUsageContributions';
import { PackedRows } from './packedRows';
import { legacyReportBridgeKey, toUsageLegacyReportRow, type UsageAnalyticsPopulation } from './projectUsageAnalyticsPopulation';
import { createUsageCoverageEvidence, type NativeUsageCoverageFacts } from './projectUsageCoverageEvidence';
import { applyReleasedUsageCarryovers, foldScopedUsageContributionsSteps, type ReleasedUsageCarryover } from './scopedUsageContributionFold';
import { isPublicEligibleUsageRow, readKeyedUsageThread } from './scopedUsageEventRow';
import { orderRuntimeObservations, resolveReleasedUsageContributions, usageAccountingSubjectKey, resolveUsageContributionSourceContext, type ResolvedScopedUsageContributions, type ScopedUsageContribution, type ScopedUsageEventRow } from './resolveScopedUsageContributions';
import { canMatchUsageFilters, createUsageSessionMembership, matchesUsageFilters, type UsageSessionMembership } from './usageQueryFilters';
import { resolveUsageCostMode } from './resolveUsageCostMode';

const legacySource = 'legacy_usage_report';

/** A row with its place among all rows of the Account, which needs no other row to be known. */
type HistoryRow = ScopedUsageEventRow & {
    /** A Runner numbers its own events. Within one instant they stand in that order, on each other's places. */
    placeCreatedAt?: Date; placeId?: string;
    /** The key of a released report. */
    reportKey?: string;
    /** A newer report without a Session has the same key. A period that reaches it leaves this one out. */
    replacedAt?: Date;
};

export type UsageHistoryPopulation = Readonly<{
    query: UsageAnalyticsQueryRequest;
    timeZoneOffsetsMinutes: readonly number[];
    /** Somebody asks for each contribution of its own. */
    single: boolean;
    paged?: boolean;
    sessionEvidence?: boolean;
    /** Somebody asks how often the model changed. */
    modelOrder: boolean;
}>;

/** Only what the count, the filters and the pages read later. */
function withKeptMetadata(row: ScopedUsageEventRow): ScopedUsageEventRow {
    const { metadata } = row;
    if (!metadata || typeof metadata !== 'object') return { ...row, metadata: undefined };
    const { usageAccounting: _accounting, accountingSubject: _subject, ...own } = metadata as Record<string, unknown>;
    if (row.scope === usageRetentionBoundaryScope) return { ...row, metadata: own };
    const { usageSum, usageAttribution, providerId, providerConnectionId } = own;
    const kept = Object.entries({ usageSum, usageAttribution, providerId, providerConnectionId }).filter(([, value]) => value !== undefined);
    return { ...row, metadata: kept.length ? Object.fromEntries(kept) : undefined };
}

const orderOf = (row: HistoryRow): UsageContributionOrder => ({ atMs: row.observedAt.getTime(),
    createdAtMs: (row.placeCreatedAt ?? row.createdAt).getTime(), id: row.placeId ?? row.id });

/** Which model each contribution used, in the order of the history. */
class UsageModelOrder {
    private readonly models = new Map<string | null, number>();
    private readonly modelIndices: number[] = [];
    private readonly moments: number[] = [];
    private readonly created: number[] = [];
    private readonly ids: string[] = [];

    add(modelId: string | null, { atMs, createdAtMs, id }: UsageContributionOrder): void {
        let model = this.models.get(modelId);
        if (model === undefined) this.models.set(modelId, model = this.models.size);
        this.modelIndices.push(model);
        this.moments.push(atMs);
        this.created.push(createdAtMs);
        this.ids.push(id);
    }

    values(): Iterable<{ modelId: string | null }> {
        const { moments, created, ids, modelIndices } = this;
        const order = Uint32Array.from(modelIndices, (_, index) => index)
            .sort((left, right) => compareUsageContributionOrder(
                { atMs: moments[left]!, createdAtMs: created[left]!, id: ids[left]! },
                { atMs: moments[right]!, createdAtMs: created[right]!, id: ids[right]! },
            ));
        const models = [...this.models.keys()].map(modelId => ({ modelId }));
        return { *[Symbol.iterator]() { for (const index of order) yield models[modelIndices[index]!]!; } };
    }
}

class UsageHistoryPopulationFold {
    private readonly modelOrder = new UsageModelOrder();
    readonly selected = new Set<string>();
    private readonly released = new Map<string, { key: string; inPeriod: boolean; codex: boolean }>();
    /** Conversations that a Session took part in before the end of the period, for its released reports. */
    private readonly conversationsBySession = new Map<string, Set<string>>();
    private linkedSessions?: ReadonlySet<string>;
    private readonly join: UsageContributionJoin;
    private readonly packed?: PackedUsageContributions;
    private readonly singles: { order: UsageContributionOrder; row: ScopedUsageContribution }[] = [];
    private readonly referenced = new Set<string>();
    private evidence!: ReturnType<typeof createUsageCoverageEvidence>;
    private readonly startMs: number;
    readonly endMs: number;
    readonly sessionMembership: UsageSessionMembership | undefined;
    /** The rows that enter the count, the same for every population with the same scope. */
    readonly scope: string;

    constructor(readonly population: UsageHistoryPopulation) {
        const { dateRange, filters } = population.query;
        this.startMs = dateRange?.startMs ?? -Infinity;
        this.endMs = dateRange?.endMs ?? Infinity;
        this.sessionMembership = createUsageSessionMembership(filters?.sessionIds);
        this.scope = JSON.stringify([dateRange?.endMs, filters?.sessionIds]);
        this.join = new UsageContributionJoin(population.timeZoneOffsetsMinutes);
        if (population.single && population.paged) this.packed = new PackedUsageContributions();
    }

    start(native: NativeUsageCoverageFacts | undefined): void {
        const { dateRange, filters } = this.population.query;
        this.evidence = createUsageCoverageEvidence(dateRange, native, filters);
    }

    containsSession(sessionId: string | null): boolean {
        return this.sessionMembership?.(sessionId) ?? true;
    }

    /** An opaque key correlates accounting rows without conferring Session membership. */
    isMember(row: ScopedUsageEventRow): boolean {
        return this.containsSession(row.sessionId) || !readKeyedUsageThread(row);
    }

    counts(row: HistoryRow): boolean {
        return row.observedAt.getTime() < this.endMs && !(row.replacedAt && row.replacedAt.getTime() < this.endMs) && this.isMember(row);
    }

    private selects(row: HistoryRow): boolean {
        const { filters } = this.population.query;
        return row.observedAt.getTime() >= this.startMs && (!filters || canMatchUsageFilters(row, filters));
    }

    /** A row in the period selects its whole conversation. */
    select(key: string, row: HistoryRow): void {
        if (!this.counts(row)) return;
        if (!this.selected.has(key) && this.selects(row)) this.selected.add(key);
        if (row.sessionId === null) return;
        const conversations = this.conversationsBySession.get(row.sessionId);
        if (conversations) conversations.add(key);
        else this.conversationsBySession.set(row.sessionId, new Set([key]));
        if (row.source !== legacySource) return;
        const prior = this.released.get(row.sessionId);
        const inPeriod = prior?.inPeriod || row.observedAt.getTime() >= this.startMs;
        const codex = prior?.codex || row.releasedCodexReport === true;
        if (inPeriod || codex) this.released.set(row.sessionId, { key, inPeriod, codex });
    }

    /** Reports need the preceding history. A Codex continuation can also need a report from before the period. */
    releasedSessionIds(): ReadonlySet<string> {
        return this.linkedSessions ??= new Set([...this.released].flatMap(([sessionId, { key, inPeriod, codex }]) =>
            (inPeriod && this.selected.has(key)) || (codex && [...this.conversationsOf(sessionId)].some(subject => this.selected.has(subject)))
                ? [sessionId] : []));
    }

    hasReleasedCodexReport(sessionId: string): boolean {
        return this.released.get(sessionId)?.codex === true;
    }

    conversationsOf(sessionId: string): ReadonlySet<string> {
        return this.conversationsBySession.get(sessionId)!;
    }

    /** A report in the view depends on linked modern history up to its observation, also before the period. */
    selectReleased(): void {
        for (const sessionId of this.releasedSessionIds()) for (const key of this.conversationsOf(sessionId)) this.selected.add(key);
    }

    selectLinked(key: string, row: HistoryRow): void {
        if (this.releasedSessionIds().has(row.sessionId!) && this.counts(row)) this.selected.add(key);
    }

    add(rows: readonly HistoryRow[], folded: FoldedConversation | undefined): void {
        const { query, modelOrder } = this.population;
        const { filters } = query;
        const publicPopulation = query.population === 'public_eligible_personal';
        const contributing = publicPopulation || filters?.execution !== undefined ? new Set<string>() : undefined;
        let hasContribution = false;
        for (const { row, order } of folded?.contributions ?? []) {
            const atMs = row.observedAt.getTime();
            if (atMs < this.startMs || atMs >= this.endMs || publicPopulation && !isPublicEligibleUsageRow(row)
                || filters && !matchesUsageFilters(row, filters)) continue;
            hasContribution = true;
            if (contributing) for (const id of row.contributingEventIds) contributing.add(id);
            if (this.packed) {
                this.packed.add(row, order);
                if (row.cost.reportedTotalId !== undefined) this.referenced.add(row.cost.reportedTotalId);
                for (const id of row.cost.reportedTotalContributionIds ?? []) this.referenced.add(id);
            } else if (this.population.single) this.singles.push({ row: withUsageContextOrder(row, order), order });
            else this.join.add(row, order);
            if (modelOrder && (!this.population.single || this.packed)) this.modelOrder.add(canonicalUsageModelPriceId(row.modelId), order);
        }
        for (const row of rows) {
            if (!this.containsSession(row.sessionId)) continue;
            const atMs = row.observedAt.getTime();
            const isBoundary = row.scope === usageRetentionBoundaryScope;
            if (atMs >= this.endMs ? !isBoundary : !this.counts(row)) continue;
            if (atMs < this.startMs && !folded && row.source !== legacySource) continue;
            if (contributing ? !((!publicPopulation || isPublicEligibleUsageRow(row)) && (contributing.has(row.id)
                || isBoundary && matchesUsageFilters(row, filters)
                // A reconciled keyed source witnesses its own window even with zero usage.
                || folded?.reconciledEvidenceIds?.has(row.id) && atMs >= this.startMs && matchesUsageFilters(row, filters)))
                : filters && !hasContribution && !matchesUsageFilters(row, filters)) continue;
            this.evidence.add(row, row.reportKey === undefined);
        }
    }

    *value(shouldYield: () => boolean): Generator<void, UsageAnalyticsPopulation, void> {
        const detail = this.packed?.ordered();
        const evidence = detail && this.population.sessionEvidence ? createUsageAccountingSessionEvidence() : undefined;
        const rows: ScopedUsageContribution[] = [];
        const operands = detail ? new PackedRows<UsageAnalyticsContribution>(true) : undefined;
        const coverageReasons = new Set<UsageAccountingCoverageReason>();
        const push = operands ? (row: ScopedUsageContribution) => {
            operands.add(projectScopedUsageContribution(row));
            for (const reason of row.coverageReasons ?? []) coverageReasons.add(reason);
        } : (row: ScopedUsageContribution) => { rows.push(row); };
        let totalContributions: UsageAnalyticsPopulation['totalContributions'] = operands ?? rows;
        if (detail) {
            let quarter: string | undefined;
            for (let index = 0; index < detail.length; index += 1) {
                const { row, order } = detail.read(index);
                const nextQuarter = this.join.quarterOf(row.observedAt.getTime());
                // Replay is ordered by the contribution's original observation, so
                // no row after this boundary can join a contribution before it.
                if (quarter !== undefined && quarter !== nextQuarter) yield* this.join.drain(shouldYield, push);
                quarter = nextQuarter;
                this.join.add(row, order, this.referenced.has(row.id), quarter);
                evidence?.add({ sessionId: row.sessionId, turnId: row.turnId,
                    sourceContext: resolveUsageContributionSourceContext(row) });
                if (shouldYield()) yield;
            }
        }
        if (this.population.single && !detail) {
            totalContributions = this.singles
                .sort((left, right) => compareUsageContributionOrder(left.order, right.order) || left.row.id.localeCompare(right.row.id)).map(({ row }) => row);
        } else {
            yield* this.join.drain(shouldYield, push);
        }
        yield;
        return { totalContributions, ...(operands && { coverageReasons: [...coverageReasons] }), detail, sessionEvidence: evidence?.value(), evidenceRows: [],
            costMode: resolveUsageCostMode(this.population.query.costMode), coverageEvidence: this.evidence.value(),
            ...(this.population.modelOrder && (!this.population.single || detail) ? { modelOrder: this.modelOrder.values() } : {}) };
    }
}

type FoldedConversation = Readonly<{
    contributions: readonly { row: ScopedUsageContribution; order: UsageContributionOrder }[];
    reconciledEvidenceIds?: ReadonlySet<string>;
}>;

/**
 * The usage of one Account for the periods of a read. Rows come in portions and are kept packed until all are there,
 * because a conversation counts as a whole. Then one conversation after the other is counted and added up.
 */
export class UsageHistory {
    private readonly rows = new PackedRows<HistoryRow>();
    private readonly conversations = new Map<string, number[]>();
    /** Conversations with a row that has a place in the coverage of every period. */
    private readonly witnesses = new Set<string>();
    /** When the records begin that tell the same as a released report. */
    private readonly bridges = new Map<string, number>();
    /** The previous update for each Session-less key, visited from newest to oldest. */
    private readonly previousReportUpdate = new Map<string, Date>();
    private readonly folds: UsageHistoryPopulationFold[];

    constructor(populations: readonly UsageHistoryPopulation[]) {
        this.folds = populations.map(population => new UsageHistoryPopulationFold(population));
    }

    /** All rows of an instant come together. Older rows come last; of those only the conversations of a period stay. */
    add(rows: readonly ScopedUsageEventRow[], isOlder?: (row: ScopedUsageEventRow) => boolean): void {
        const ordered = orderRuntimeObservations(rows);
        const places = [...rows].sort((left, right) => compareUsageContributionOrder(orderOf(left), orderOf(right)));
        ordered.forEach((row, index) => {
            const place = places[index]!;
            if (isOlder && !(isOlder(row) && this.wants(row))) return;
            if (row.source === legacySource) {
                const key = legacyReportBridgeKey(row.sessionId, readLegacyUsageReportKey(row.metadata));
                this.bridges.set(key, Math.min(this.bridges.get(key) ?? Infinity, row.observedAt.getTime()));
            }
            this.keep(place === row ? row : { ...row, placeCreatedAt: place.createdAt, placeId: place.id });
        });
    }

    /** Only Sessions represented in a population need their native completeness facts. */
    acceptsCoverage(row: ScopedUsageEventRow): boolean {
        return this.folds.some(fold => fold.containsSession(row.sessionId));
    }

    private wants(row: ScopedUsageEventRow): boolean {
        const key = usageAccountingSubjectKey(row);
        return row.scope === usageRetentionBoundaryScope || this.folds.some(fold => fold.selected.has(key));
    }

    /** The Sessions of released reports in a period. Their other conversations count up to the report. */
    releasedSessionIds(): ReadonlySet<string> {
        return new Set(this.folds.flatMap(fold => [...fold.releasedSessionIds()]));
    }

    /**
     * Older rows of those Sessions, before all other older rows. Every conversation that they belong to is wanted as a
     * whole from then on, also its rows that name another Session or none.
     */
    selectLinked(rows: readonly ScopedUsageEventRow[]): void {
        for (const row of rows) {
            const key = usageAccountingSubjectKey(row);
            for (const fold of this.folds) fold.selectLinked(key, row);
        }
    }

    /**
     * Before the rows, because a report that changes meanwhile moves to its new time, and only its records still tell the
     * old one. Reports with the same key and no Session come in their canonical order: the newest first.
     */
    addReports(reports: UsageAnalyticsSnapshot['legacyReports']): void {
        for (const report of reports) {
            const replacedAt = report.sessionId === null ? this.previousReportUpdate.get(report.key) : undefined;
            if (report.sessionId === null) this.previousReportUpdate.set(report.key, report.updatedAt);
            const row = toUsageLegacyReportRow(report);
            if (row) this.keep({ ...row, reportKey: report.key, ...(replacedAt && { replacedAt }) });
        }
    }

    private keep(row: HistoryRow): void {
        const key = usageAccountingSubjectKey(row);
        const index = this.rows.add(withKeptMetadata(row));
        const conversation = this.conversations.get(key);
        if (conversation) conversation.push(index);
        else this.conversations.set(key, [index]);
        for (const fold of this.folds) fold.select(key, row);
        if (row.scope === usageRetentionBoundaryScope || row.source === legacySource) this.witnesses.add(key);
    }

    private read(key: string): HistoryRow[] {
        // An import can move a row while the history is read. Its later form counts.
        return [...new Map(this.conversations.get(key)!.map(index => this.rows.read(index)).map(row => [row.id, row])).values()]
            .filter(row => !this.isToldByRecords(row))
            .sort((left, right) => compareUsageContributionOrder(orderOf(left), orderOf(right)));
    }

    /** Records that begin after the report tell only what it gained while the history was read. Then both count. */
    private isToldByRecords({ sessionId, reportKey, observedAt }: HistoryRow): boolean {
        return reportKey !== undefined && this.bridges.get(legacyReportBridgeKey(sessionId, reportKey))! <= observedAt.getTime();
    }

    private resolveReleased(sessionId: string, fold: UsageHistoryPopulationFold) {
        const rows = [...fold.conversationsOf(sessionId)].flatMap(key => this.read(key))
            .filter(row => row.sessionId === sessionId && fold.counts(row));
        const reports = rows.filter(row => row.source === legacySource);
        const modern = rows.filter(row => row.source !== legacySource);
        return resolveReleasedUsageContributions(reports, modern, new Map(reports.map((row, index) => [row.id, index])));
    }

    private *fold(rows: readonly HistoryRow[], fold: UsageHistoryPopulationFold, released: (sessionId: string) => ReturnType<UsageHistory['resolveReleased']>,
        shouldYield: () => boolean): Generator<void, FoldedConversation, void> {
        const counted = rows.filter(row => fold.counts(row));
        const ranks = new Map(counted.map((row, index) => [row.id, index]));
        // A row that says nothing about its conversation can share one with a released report of its Session. It counts
        // for itself, and the report, which is a total, adds only what the other rows do not tell: the larger one stands.
        const isReleased = (row: HistoryRow) => row.source === legacySource && row.sessionId !== null;
        const reports = counted.filter(isReleased);
        const others = reports.length ? counted.filter(row => !isReleased(row)) : counted;
        const parts: ResolvedScopedUsageContributions[] = [];
        const carryovers = new Map<string, ReleasedUsageCarryover>();
        for (const row of others) {
            if (!row.sessionId || !fold.hasReleasedCodexReport(row.sessionId)) continue;
            const carryover = released(row.sessionId).carryovers.get(row.id);
            if (carryover) carryovers.set(row.id, carryover);
        }
        if (others.length) parts.push(yield* foldScopedUsageContributionsSteps(others, ranks, shouldYield, fold.sessionMembership));
        if (reports.length) parts.push(released(reports[0]!.sessionId!).reports);
        return { reconciledEvidenceIds: parts.find(part => part.reconciledEvidenceIds)?.reconciledEvidenceIds,
            contributions: parts.flatMap(part => applyReleasedUsageCarryovers(part.totalContributions, carryovers))
                .map(row => ({ row, order: orderOf(counted[ranks.get(row.id)!]!) })) };
    }

    /** Consume the captured history, keeping only folded operands for delivery. */
    *project(native: NativeUsageCoverageFacts | undefined, shouldYield: () => boolean): Generator<void, UsageAnalyticsPopulation[], void> {
        for (const fold of this.folds) {
            fold.start(native);
            fold.selectReleased();
        }
        const releasedByScope = new Map<string, Map<string, ReturnType<UsageHistory['resolveReleased']>>>();
        const released = (fold: UsageHistoryPopulationFold, sessionId: string) => {
            if (!fold.hasReleasedCodexReport(sessionId)) return this.resolveReleased(sessionId, fold);
            const sessions = releasedByScope.get(fold.scope) ?? new Map();
            releasedByScope.set(fold.scope, sessions);
            const existing = sessions.get(sessionId);
            if (existing) return existing;
            const resolved = this.resolveReleased(sessionId, fold);
            sessions.set(sessionId, resolved);
            return resolved;
        };
        for (const key of this.conversations.keys()) {
            const always = this.witnesses.has(key);
            const folds = this.folds.filter(fold => always || fold.selected.has(key));
            if (!folds.length) continue;
            const rows = this.read(key);
            const byScope = new Map<string, FoldedConversation>();
            for (const fold of folds) {
                let folded = byScope.get(fold.scope);
                if (!folded && fold.selected.has(key)) byScope.set(fold.scope, folded = yield* this.fold(rows, fold, sessionId => released(fold, sessionId), shouldYield));
                fold.add(rows, fold.selected.has(key) ? folded : undefined);
                if (shouldYield()) yield;
            }
        }
        // All released-report lookbacks and conversation replays are finished.
        // Ordered pages and totals below use the separate folded contributions.
        this.rows.clear();
        this.conversations.clear();
        this.witnesses.clear();
        this.bridges.clear();
        this.previousReportUpdate.clear();
        releasedByScope.clear();
        const populations: UsageAnalyticsPopulation[] = [];
        for (const fold of this.folds) {
            populations.push(yield* fold.value(shouldYield));
            yield;
        }
        return populations;
    }
}
