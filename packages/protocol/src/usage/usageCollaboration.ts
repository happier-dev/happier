import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { ExecutionRunLaunchOriginSchema } from '../execution/runs/startRequest.js';
import { BackendTargetRefV2InputSchema, readBackendTargetRefV2 } from '../backends/targets/backendTargetRefV2.js';
import { isGenericSubAgentToolName, readSubAgentToolResultRecord, readSubAgentToolRunId, readSubAgentToolSidechainId } from '../tools/v2/subAgentFamilies.js';
import { readCurrentUsageSessionWorkFactsV1, type OpenedUsageSession } from './usageWorkEvidence.js';
import type { UsageWorkIntervalFact } from './usageWorkIntervals.js';

export const UsageCollaborationRelationSchema = lazyZodSchema(() => z.enum(['spawn', 'run', 'native', 'review', 'plan', 'report', 'replay', 'handoff']));
export type UsageCollaborationRelation = z.infer<typeof UsageCollaborationRelationSchema>;
/** Private, content-free evidence. Null attribution is never filled from current Session metadata. */
export interface UsageCollaborationFact {
    evidenceId: string;
    workId: string | null;
    sourceSessionId: string | null;
    targetId: string;
    /** Witnessed native identity for the host Run representation, retained across opened pages. */
    nativeTargetId?: string;
    sourceAgentId: string | null;
    targetAgentId: string | null;
    observedAtMs: number | null;
    relation: UsageCollaborationRelation;
}
const CountSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));
/** Presentation-only additive output; all envelopes and nested rows are closed. */
export const UsageCollaborationSummarySchema = lazyZodSchema(() => z.strictObject({
    coverage: z.literal('partial'),
    edges: z.array(z.strictObject({ sourceAgentId: z.nullable(z.string()), targetAgentId: z.nullable(z.string()),
        relation: UsageCollaborationRelationSchema, count: CountSchema })),
    unknownTimestampCount: CountSchema,
    unknownSourceAgentCount: CountSchema,
    unknownTargetAgentCount: CountSchema,
}));
export type UsageCollaborationSummary = z.infer<typeof UsageCollaborationSummarySchema>;

/** Prepared witnesses retain global representation precedence; they are not Session subtotals. */
export type PreparedUsageCollaborationFact = Readonly<{
    source: UsageCollaborationFact; fact: UsageCollaborationFact; identity: string;
    unknownTimestamp: boolean; inPeriod: boolean;
}>;
function collaborationIdentity(fact: Pick<UsageCollaborationFact, 'relation' | 'sourceSessionId' | 'targetId' | 'evidenceId'>) {
    const relation = fact.relation === 'review' || fact.relation === 'plan' ? 'run' : fact.relation;
    return JSON.stringify([relation, fact.relation === 'report' ? fact.sourceSessionId : null,
        fact.targetId, fact.relation === 'handoff' ? fact.evidenceId : null]);
}
export function prepareUsageCollaborationFacts(facts: readonly UsageCollaborationFact[],
    period: Readonly<{ startMs: number; endMs: number }>): readonly PreparedUsageCollaborationFact[] {
    return facts.map(source => {
        const fact = { ...source };
        const unknownTimestamp = fact.observedAtMs === null || !Number.isSafeInteger(fact.observedAtMs) || fact.observedAtMs < 0;
        return { source, fact, identity: collaborationIdentity(fact), unknownTimestamp,
            inPeriod: !unknownTimestamp && fact.observedAtMs! >= period.startMs && fact.observedAtMs! < period.endMs };
    });
}

type CollaborationCandidate = Pick<PreparedUsageCollaborationFact, 'fact' | 'identity'>;

function blockingNativeTarget(fact: UsageCollaborationFact | undefined): string | undefined {
    return fact?.relation === 'native' ? undefined : fact?.nativeTargetId || undefined;
}

function preferCollaborationFact(fact: UsageCollaborationFact, previous: UsageCollaborationFact | undefined): boolean {
    return !previous || fact.observedAtMs !== null && (previous.observedAtMs === null || fact.observedAtMs < previous.observedAtMs)
        || fact.observedAtMs === previous.observedAtMs && (previous.relation === 'run' && fact.relation !== 'run'
            || previous.sourceAgentId === null && fact.sourceAgentId !== null);
}

function createDistinctCollaborationFold<T extends CollaborationCandidate>() {
    const winners = new Map<string, T>();
    const winningRunReferences = new Map<string, number>();
    const changeRunReference = (targetId: string, change: number) => {
        const count = (winningRunReferences.get(targetId) ?? 0) + change;
        if (count === 0) winningRunReferences.delete(targetId);
        else winningRunReferences.set(targetId, count);
    };
    function append(candidates: readonly T[]) {
        const blockedOnPage = new Set<string>();
        for (const { fact } of candidates) {
            const target = blockingNativeTarget(fact);
            if (target) blockedOnPage.add(target);
        }
        // A candidate may suppress a native fact even when another run wins.
        for (const targetId of blockedOnPage) {
            winners.delete(collaborationIdentity({ relation: 'native', targetId, sourceSessionId: null, evidenceId: targetId }));
        }
        for (const candidate of candidates) {
            const { fact, identity } = candidate;
            if (fact.relation === 'native' && (blockedOnPage.has(fact.targetId) || winningRunReferences.has(fact.targetId))) continue;
            const previous = winners.get(identity)?.fact;
            if (!preferCollaborationFact(fact, previous)) continue;
            const previousTarget = blockingNativeTarget(previous);
            const nextTarget = blockingNativeTarget(fact);
            if (previousTarget !== nextTarget) {
                if (previousTarget) {
                    // The displaced run was still a candidate for this page.
                    blockedOnPage.add(previousTarget);
                    changeRunReference(previousTarget, -1);
                }
                if (nextTarget) changeRunReference(nextTarget, 1);
            }
            winners.set(identity, candidate);
        }
    }
    return { append, values: () => winners.values() };
}

function distinctCollaborationFacts<T extends CollaborationCandidate>(facts: readonly T[]): T[] {
    const fold = createDistinctCollaborationFold<T>();
    fold.append(facts);
    return [...fold.values()];
}

export function resolveUsageCollaboration(input: Readonly<{
    facts: readonly UsageCollaborationFact[]; period: Readonly<{ startMs: number; endMs: number }>;
}>): UsageCollaborationSummary {
    return resolvePreparedUsageCollaboration(prepareUsageCollaborationFacts(input.facts, input.period));
}
export function resolvePreparedUsageCollaboration(facts: readonly PreparedUsageCollaborationFact[]): UsageCollaborationSummary {
    const result: UsageCollaborationSummary = { coverage: 'partial', edges: [], unknownTimestampCount: 0,
        unknownSourceAgentCount: 0, unknownTargetAgentCount: 0 };
    const edges = new Map<string, UsageCollaborationSummary['edges'][number]>();
    for (const { fact, unknownTimestamp, inPeriod } of distinctCollaborationFacts(facts)) {
        if (unknownTimestamp) {
            result.unknownTimestampCount += 1;
            continue;
        }
        if (!inPeriod) continue;
        if (fact.sourceAgentId === null) result.unknownSourceAgentCount += 1;
        if (fact.targetAgentId === null) result.unknownTargetAgentCount += 1;
        const key = JSON.stringify([fact.sourceAgentId, fact.targetAgentId, fact.relation]);
        const edge = edges.get(key) ?? { sourceAgentId: fact.sourceAgentId, targetAgentId: fact.targetAgentId, relation: fact.relation, count: 0 };
        edge.count += 1;
        edges.set(key, edge);
    }
    result.edges = [...edges.values()].sort((a, b) => JSON.stringify([a.relation, a.sourceAgentId, a.targetAgentId])
        .localeCompare(JSON.stringify([b.relation, b.sourceAgentId, b.targetAgentId])));
    return result;
}

export interface UsageCollaborationToolEvidence {
    id: string;
    name: string;
    input?: unknown;
    result?: unknown;
    observedAtMs: number | null;
    nativeAgentId: string | null;
}
const launchOriginReadSchema = lazyZodSchema(() => createStoredReadSchema(ExecutionRunLaunchOriginSchema));
const targetReadSchema = lazyZodSchema(() => createStoredReadSchema(BackendTargetRefV2InputSchema));
const id = (value: unknown) => typeof value === 'string' && value.trim() ? value : null;
const timestamp = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** The only structured tool payload leaves consumed by Usage collaboration. */
export const USAGE_COLLABORATION_TOOL_LEAF_KEYS = [
    'runId', 'sidechainId', 'callId', 'launchOrigin', 'backendTarget', 'intent', 'startedAtMs',
] as const;

/** Remove bodies without changing input/result precedence or interpreting text blocks. */
export function projectUsageCollaborationToolPayload(value: unknown): Record<string, unknown> | null {
    const record = readSubAgentToolResultRecord(value);
    if (!record) return null;
    const projected: Record<string, unknown> = {};
    for (const key of USAGE_COLLABORATION_TOOL_LEAF_KEYS) {
        const leaf = record[key];
        if (leaf === undefined) continue;
        if (leaf === null) { projected[key] = null; continue; }
        // Nonnull invalid input must still suppress the result fallback. False
        // preserves that fact without retaining malformed prose or nested bodies.
        if (key === 'launchOrigin') {
            const parsed = launchOriginReadSchema.safeParse(leaf);
            projected[key] = parsed.success && parsed.data.kind === 'session'
                ? { kind: 'session', sessionId: parsed.data.sessionId } : false;
        } else if (key === 'backendTarget') {
            const parsed = targetReadSchema.safeParse(leaf);
            projected[key] = parsed.success ? parsed.data : false;
        } else if (key === 'intent') {
            projected[key] = leaf === 'review' || leaf === 'plan' ? leaf : false;
        } else if (key === 'startedAtMs') {
            projected[key] = timestamp(leaf) ?? false;
        } else {
            projected[key] = typeof leaf === 'string' ? leaf : false;
        }
    }
    return projected;
}

type SessionTurnEntry = Pick<NonNullable<OpenedUsageSession['sessionTurns']>['turns'][number], 'turnId' | 'agentId' | 'startedAt' | 'terminalAt' | 'status'>;
type ClosedTurnInterval = Readonly<{ startedAt: number; terminalAt: number; turn: SessionTurnEntry }>;
type TurnIntervalIndex = Readonly<{
    open: readonly SessionTurnEntry[];
    closed: readonly ClosedTurnInterval[];
    closedPrefixMaxEnd: readonly number[];
}>;
const turnIntervalIndexCache = new WeakMap<readonly SessionTurnEntry[], TurnIntervalIndex>();

const savedTurnsCache = new WeakMap<readonly UsageWorkIntervalFact[], readonly SessionTurnEntry[]>();
const NO_TURNS: readonly SessionTurnEntry[] = [];

/** The Session's witnessed turns. A compact Session keeps them as its saved busy intervals, one for each turn. */
function readUsageSessionTurnWitnesses(session: OpenedUsageSession): readonly SessionTurnEntry[] {
    if (session.sessionTurns) return session.sessionTurns.sessionId === session.id ? session.sessionTurns.turns : NO_TURNS;
    const facts = readCurrentUsageSessionWorkFactsV1(session)?.evidence.facts;
    if (!facts) return NO_TURNS;
    const cached = savedTurnsCache.get(facts);
    if (cached) return cached;
    const turns = facts.flatMap((fact): SessionTurnEntry[] => fact.kind !== 'busy' ? [] : [{ turnId: fact.evidenceId,
        ...(fact.agentId === null ? {} : { agentId: fact.agentId }), startedAt: fact.startMs,
        status: fact.endMs === null ? 'in_progress' : 'completed', ...(fact.endMs === null ? {} : { terminalAt: fact.endMs }) }]);
    savedTurnsCache.set(facts, turns);
    return turns;
}

function getTurnIntervalIndex(turns: readonly SessionTurnEntry[]): TurnIntervalIndex {
    const cached = turnIntervalIndexCache.get(turns);
    if (cached) return cached;
    const open: SessionTurnEntry[] = [];
    const closed: ClosedTurnInterval[] = [];
    for (let index = 0; index < turns.length; index++) {
        const turn = turns[index]!;
        if (turn.terminalAt !== undefined) {
            if (turn.startedAt < turn.terminalAt) closed.push({ startedAt: turn.startedAt, terminalAt: turn.terminalAt, turn });
        } else if (turn.status === 'in_progress') {
            open.push(turn);
        }
    }
    open.sort((left, right) => left.startedAt - right.startedAt);
    closed.sort((left, right) => left.startedAt - right.startedAt);
    const closedPrefixMaxEnd = new Array<number>(closed.length);
    let maxEnd = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < closed.length; index++) {
        const end = closed[index]!.terminalAt;
        if (end > maxEnd) maxEnd = end;
        closedPrefixMaxEnd[index] = maxEnd;
    }
    const index: TurnIntervalIndex = { open, closed, closedPrefixMaxEnd };
    turnIntervalIndexCache.set(turns, index);
    return index;
}

function upperBoundByStartedAt(items: readonly { startedAt: number }[], instant: number): number {
    let low = 0;
    let high = items.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (items[mid]!.startedAt <= instant) low = mid + 1;
        else high = mid;
    }
    return low;
}

/** A unique witnessed Turn can identify the Agent at an event time; overlap supplies no relation itself. */
function turnAt(session: OpenedUsageSession, instant: number | null) {
    if (instant === null) return null;
    const index = getTurnIntervalIndex(readUsageSessionTurnWitnesses(session));
    let matched: SessionTurnEntry | null = null;
    if (index.open.length > 0) {
        const openMatches = upperBoundByStartedAt(index.open, instant);
        if (openMatches > 1) return null;
        if (openMatches === 1) matched = index.open[0]!;
    }
    const closedLimit = upperBoundByStartedAt(index.closed, instant);
    for (let i = closedLimit - 1; i >= 0; i--) {
        if (index.closedPrefixMaxEnd[i]! <= instant) break;
        const entry = index.closed[i]!;
        if (instant < entry.terminalAt) {
            if (matched !== null) return null;
            matched = entry.turn;
        }
    }
    return matched;
}

/** The metadata relationship owner also supplies timing-only publication without a Session identity. */
export function readUsageCollaborationMetadata(metadata: OpenedUsageSession['metadata']): Readonly<{
    source: string | undefined; replayAt: number | null;
    handoff: NonNullable<OpenedUsageSession['metadata']>['handoffV1'];
}> {
    const fork = metadata?.forkV1;
    const replay = metadata?.replaySeedV1;
    return { source: fork?.parentSessionId ?? replay?.sourceSessionId,
        replayAt: timestamp(fork?.createdAtMs ?? replay?.createdAtMs), handoff: metadata?.handoffV1 };
}

/** Join only a source Session already admitted by the query owner; this never requests another Session. */
export function resolveUsageCollaborationHistoricalSource(fact: UsageCollaborationFact, source: OpenedUsageSession | undefined,
    admittedWork?: ReadonlySet<string>, previous?: UsageCollaborationFact): UsageCollaborationFact {
    if (fact.sourceAgentId !== null || !source || fact.sourceSessionId !== source.id) return fact;
    const turn = turnAt(source, fact.observedAtMs);
    // Resolve against the original turns first: filtering before the time join
    // could turn overlapping, ambiguous history into a false unique witness.
    if (!turn || admittedWork && !admittedWork.has(JSON.stringify([source.id, turn.turnId]))) return fact;
    const sourceAgentId = turn.agentId ?? null;
    if (sourceAgentId === null) return fact;
    return previous?.sourceAgentId === sourceAgentId ? previous : { ...fact, sourceAgentId };
}

type SessionCollaborationPage = Readonly<{
    tools: readonly UsageCollaborationToolEvidence[];
    observedSidechainIds: ReadonlySet<string>;
}>;

/** Retain selected collaboration facts across pages while joining tools only within one page. */
export function createSessionUsageCollaborationProjector(session: OpenedUsageSession,
    retained?: readonly UsageCollaborationFact[]): Readonly<{
        appendPage: (page: SessionCollaborationPage) => void;
        finish: () => UsageCollaborationFact[];
    }> {
    const fold = createDistinctCollaborationFold<CollaborationCandidate>();
    const metadataFacts: UsageCollaborationFact[] = [];
    const make = (relation: UsageCollaborationRelation, targetId: string, observedAtMs: number | null,
        sourceSessionId: string | null, targetAgentId: string | null = null, evidenceId = targetId): UsageCollaborationFact => {
        const turn = turnAt(session, observedAtMs);
        return { relation, targetId, observedAtMs, sourceSessionId, targetAgentId, evidenceId,
            sourceAgentId: sourceSessionId === session.id ? turn?.agentId ?? null : null,
            workId: turn ? JSON.stringify([session.id, turn.turnId]) : null };
    };
    const { source, replayAt, handoff } = readUsageCollaborationMetadata(session.metadata);
    if (!source && (session.origin?.kind === 'session' || session.origin?.kind === 'execution_run')) {
        // The admitted origin projection exposes kind, not the immutable parent Session id.
        // Current manager membership must never substitute that missing birth provenance.
        metadataFacts.push(make('spawn', `session:${session.id}`, timestamp(session.createdAt), null));
    }
    if (session.manager?.sessionId) metadataFacts.push(make('report', `session:${session.manager.sessionId}`, null, session.id));
    if (source) metadataFacts.push(make('replay', `session:${session.id}`, replayAt, source,
        turnAt(session, replayAt)?.agentId ?? null));
    if (handoff) metadataFacts.push({ ...make('handoff', `session:${session.id}`, timestamp(handoff.completedAtMs), session.id,
        handoff.agentId, JSON.stringify([session.id, handoff.sourceMachineId, handoff.targetMachineId, handoff.completedAtMs])),
        sourceAgentId: handoff.agentId });

    // A dropped candidate can still suppress a sibling on the first page.
    // Admit the retained seed and that page together before keeping only winners.
    let firstPage: readonly UsageCollaborationFact[] | undefined = [
        ...metadataFacts, ...(retained ?? []).filter(fact => ['run', 'native', 'review', 'plan'].includes(fact.relation)),
    ];
    const appendFacts = (facts: readonly UsageCollaborationFact[]) => {
        fold.append(facts.map(fact => ({ fact, identity: collaborationIdentity(fact) })));
    };
    function appendPage(input: SessionCollaborationPage) {
        const merged = new Map<string, UsageCollaborationToolEvidence>();
        for (const tool of input.tools) {
            const previous = merged.get(tool.id);
            merged.set(tool.id, { ...previous, ...tool, name: tool.name || previous?.name || '',
                input: tool.input ?? previous?.input, result: tool.result ?? previous?.result,
                observedAtMs: previous?.observedAtMs ?? tool.observedAtMs,
                nativeAgentId: previous?.nativeAgentId ?? tool.nativeAgentId });
        }
        const runs: UsageCollaborationFact[] = [];
        const native: UsageCollaborationFact[] = [];
        for (const tool of merged.values()) {
            if (tool.name !== 'SubAgentRun' && !isGenericSubAgentToolName(tool.name)) continue;
            const toolInput = projectUsageCollaborationToolPayload(tool.input);
            const toolResult = projectUsageCollaborationToolPayload(tool.result);
            const structuredTool = { id: tool.id, input: toolInput, result: toolResult };
            const sidechainId = readSubAgentToolSidechainId(structuredTool, tool.name);
            const runId = readSubAgentToolRunId(structuredTool);
            if (tool.name === 'SubAgentRun' && runId) {
                const origin = launchOriginReadSchema.safeParse(toolInput?.launchOrigin ?? toolResult?.launchOrigin);
                const target = targetReadSchema.safeParse(toolInput?.backendTarget ?? toolResult?.backendTarget);
                let targetAgentId: string | null = null;
                if (target.success) {
                    try {
                        const resolved = readBackendTargetRefV2(target.data);
                        // A configured definition id is not an Agent identity.
                        targetAgentId = resolved.configuredBackendId ? null : resolved.backendId;
                    } catch { /* An unresolvable contributed identity remains Unknown. */ }
                }
                const intent = toolInput?.intent ?? toolResult?.intent;
                const relation = intent === 'review' || intent === 'plan' ? intent : 'run';
                const observedAtMs = timestamp(toolInput?.startedAtMs ?? toolResult?.startedAtMs) ?? tool.observedAtMs;
                runs.push({ ...make(relation, `run:${runId}`, observedAtMs,
                    origin.success && origin.data.kind === 'session' ? origin.data.sessionId : null, targetAgentId, tool.id),
                    ...(sidechainId ? { nativeTargetId: `sidechain:${session.id}:${sidechainId}` } : {}) });
            } else if (sidechainId && (id(toolInput?.sidechainId) || id(toolResult?.sidechainId) || input.observedSidechainIds.has(sidechainId))) {
                native.push(make('native', `sidechain:${session.id}:${sidechainId}`, tool.observedAtMs,
                    session.id, tool.nativeAgentId, tool.id));
            }
        }
        appendFacts([...(firstPage ?? []), ...runs, ...native]);
        firstPage = undefined;
    }
    return {
        appendPage,
        finish() {
            if (firstPage) {
                appendFacts(firstPage);
                firstPage = undefined;
            }
            return Array.from(fold.values(), row => row.fact);
        },
    };
}
