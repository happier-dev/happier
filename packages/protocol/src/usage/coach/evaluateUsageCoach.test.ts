import { bundledUsageModelPriceCatalog } from '../usageModelPriceCatalog.js';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { applyUsageCoachPreferences, evaluateUsageCoach } from './evaluateUsageCoach.js';
import { USAGE_COACH_DETECTOR_IDS, UsageCoachEvaluationSchema, type UsageCoachEvaluationInput,
    type UsageCoachDetectorId } from './coachFinding.js';
import type { UsagePromptComposition } from './usagePromptComposition.js';
import type { UsageMcpBindingUsage } from './usageMcpBindingUsage.js';
import { getUsageQueryKey, normalizeUsageQuery } from '../../inputs/usageQuery.js';
import { projectUsageAnalyticsSummary } from '../usageSummary.js';
import { UsageCoachRemedySchema } from './coachRemedy.js';
import { SessionSpawnNewInputV2Schema } from '../../sessions/creation/sessionSpawnNewInputV2.js';
import { UsageAnalyticsQueryRequestSchema, UsageAnalyticsQueryResponseSchema, UsageRequestAttributionSchema, type UsageAnalyticsQueryResponse } from '../usageAnalyticsContracts.js';

const base: UsageCoachEvaluationInput = { queryKey: 'q', period: { startMs: 0, endMs: 1000 }, asOfMs: 1000, currentness: 'current' };
const result = (input: Partial<UsageCoachEvaluationInput>, id: UsageCoachDetectorId) =>
    evaluateUsageCoach({ ...base, ...input }, bundledUsageModelPriceCatalog).evaluations.find(row => row.detectorId === id)!;
const component: UsagePromptComposition['components'][number] = { sourceId: '1'.repeat(64), kind: 'instructions',
    digest: 'a'.repeat(64), location: 'system', byteLength: 20, tokenCount: null, tokenizerId: null, cacheClass: 'unknown', overlap: 'none' };
const composition: UsagePromptComposition = { v: 1, evidenceId: 'prompt', sessionId: 's', turnId: 't', inputId: 'i',
    observedAtMs: 10, boundary: 'host_pre_dispatch', deliveryKind: 'newTurn', coverage: 'host_only',
    components: [component], nativePrefix: null, contextWindowTokens: null };

describe('evidence-bound usage coach', () => {
    it('visits each owner proposal once and withholds Apply when exact evidence has two proposals', () => {
        const prompt = { ...composition, components: [component, { ...component, sourceId: '2'.repeat(64) }] };
        const permission = { workId: 'w', requestId: 'approval', requestedAtMs: 10, decidedAtMs: 40,
            toolId: 'shell', answeringClientCategory: null };
        const input = { ...base, composition: [prompt], detail: { coverage: 'partial' as const, permissions: [permission] } };
        const remedy = { kind: 'setting' as const, anchor: 'instructions', value: true };
        let proposalVisits = 0;
        const admittedRemedies = ['other-prompt', 'other-approval', 'prompt'].map((evidenceId, index) => ({
            get detectorId() {
                proposalVisits++;
                return index === 1 ? 'approval_friction' as const : 'duplicated_instructions' as const;
            },
            evidenceIds: [evidenceId, evidenceId], remedy,
        }));
        const evaluated = evaluateUsageCoach({ ...input, admittedRemedies }, bundledUsageModelPriceCatalog);
        expect(evaluated.findings.find(finding => finding.detectorId === 'duplicated_instructions')?.remedy).toEqual(remedy);
        expect(evaluated.findings.find(finding => finding.detectorId === 'approval_friction')?.remedy).toBeNull();
        expect(proposalVisits).toBe(admittedRemedies.length);
        const ambiguous = evaluateUsageCoach({ ...input, admittedRemedies: [...admittedRemedies,
            { detectorId: 'duplicated_instructions', evidenceIds: ['prompt'], remedy }] }, bundledUsageModelPriceCatalog);
        expect(ambiguous.findings.find(finding => finding.detectorId === 'duplicated_instructions')?.action).toBeNull();
    });
    it('sends one canonical SHA-256 input per finding to the native digest and preserves its full key and state', async () => {
        const duplicate = { ...composition, components: [component, { ...component, sourceId: '2'.repeat(64) }] };
        const input = { ...base, composition: [duplicate, { ...duplicate, evidenceId: 'earlier', observedAtMs: 8 }],
            admittedRemedies: [{ detectorId: 'duplicated_instructions', evidenceIds: ['earlier', duplicate.evidenceId],
                remedy: { kind: 'setting', anchor: 'instructions', value: true } }],
        } satisfies UsageCoachEvaluationInput;
        const portable = evaluateUsageCoach(input, bundledUsageModelPriceCatalog);
        expect(portable.findings).toHaveLength(1);
        const suppression = { suppressions: [{ kind: 'snoozed' as const, untilMs: 2_000, evidenceKey: portable.findings[0]!.evidenceKey }] };
        const calls: Uint8Array[] = [];
        const nativeSha256 = async (bytes: Uint8Array) => {
            calls.push(bytes);
            return createHash('sha256').update(bytes).digest();
        };
        const evaluateNative = (evidence: typeof input.composition, previousEvaluation?: typeof portable) => evaluateUsageCoach(
            { ...input, composition: evidence, previousEvaluation }, bundledUsageModelPriceCatalog, undefined, nativeSha256);
        const native = await evaluateNative([...input.composition].reverse());
        expect(calls).toHaveLength(1);
        expect(native).toEqual(portable);
        expect(native.findings[0]?.action?.evidenceKey).toBe(portable.findings[0]?.evidenceKey);
        expect(applyUsageCoachPreferences(native, suppression, 1_000).findings[0]?.state.snoozedUntilMs).toBe(2_000);

        const progressed = await evaluateUsageCoach({ ...input, asOfMs: (input.asOfMs ?? 0) + 1,
            previousEvaluation: native }, bundledUsageModelPriceCatalog, undefined, nativeSha256);
        expect(progressed.asOfMs).toBe((input.asOfMs ?? 0) + 1);
        expect(progressed.findings[0]?.evidenceKey).toBe(native.findings[0]?.evidenceKey);
        expect(calls, 'progress with the same bound facts must reuse its admitted digest').toHaveLength(1);

        const changed = await evaluateNative([{ ...duplicate, evidenceId: 'replacement' }, input.composition[1]!], progressed);
        expect(calls).toHaveLength(2);
        expect(changed.findings[0]?.action).toBeNull();
        expect(applyUsageCoachPreferences(changed, suppression, 1_000).findings[0]?.state.snoozedUntilMs).toBeNull();
    });
    it('does not inspect disabled check evidence, including model Off', () => {
        const detail = { coverage: 'partial' as const, get modelRequests(): never { throw new Error('Disabled model was evaluated'); } };
        expect(result({ detail, preferences: { v: 1, disabledChecks: [], modelSuggestion: 'off' } }, 'model_misfit').status).toBe('disabled');
        expect(result({ detail, preferences: { v: 1, disabledChecks: ['model_misfit'], modelSuggestion: 'suggest_with_estimates' } }, 'model_misfit').status).toBe('disabled');
        expect(result({ detail, preferences: null }, 'model_misfit').status).toBe('insufficient_evidence');
        const disabled = evaluateUsageCoach({ ...base, composition: [{ ...composition, components: [{ ...component, byteLength: -1 }] }],
            preferences: { v: 1, disabledChecks: [...USAGE_COACH_DETECTOR_IDS], modelSuggestion: 'suggest_with_estimates' } }, bundledUsageModelPriceCatalog);
        expect(disabled.evaluations.every(row => row.status === 'disabled')).toBe(true);
        expect(disabled.findings).toEqual([]);
        expect(UsageCoachEvaluationSchema.safeParse(disabled).success).toBe(true);
    });
    it('compares completed identical host requests through exact turn/model/source cost facts, without claiming task quality', () => {
        const requestIdentity = { scopeKey: 'a'.repeat(64), digest: 'b'.repeat(64),
            selection: { agentTargetKey: 'agent:happier.agent.codex:codex', providerConnectionId: null, modelId: 'heavy' } };
        const requests = [{ evidenceId: 'heavy-request', observedAtMs: 100, startedAtMs: 50,
            sessionId: 's', turnId: 'heavy-turn', requestIdentity },
        { evidenceId: 'light-request', observedAtMs: 200, startedAtMs: 150, sessionId: 's', turnId: 'light-turn',
            requestIdentity: { ...requestIdentity, selection: { ...requestIdentity.selection, modelId: 'light' } } }];
        const contribution = (id: string, turnId: string, modelId: string, amount: number, observedAtMs: number) => ({
            id, turnId, modelId, observedAtMs, sessionId: 's', agentId: 'codex', providerConnectionId: null, providerAttribution: 'known',
            machineId: 'machine', projectKey: null, workspaceId: null, source: 'native',
            tokens: { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 },
            cost: { reportedUsd: amount, estimatedUsd: 0, currency: 'USD', costSource: 'provider_reported' as const },
        });
        const accounting = UsageAnalyticsQueryResponseSchema.parse({ v: 1,
            totals: { tokens: { input: 20, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 30 },
                cost: { reportedUsd: 5, estimatedUsd: 0, currency: 'USD' }, eventCount: 2 },
            contributions: [contribution('high', 'heavy-turn', 'heavy', 4, 90), contribution('low', 'light-turn', 'light', 1, 190)],
            coverage: { status: 'complete', reasons: [], sources: [{ source: 'native', path: 'native', status: 'available',
                eventCount: 2, historyComplete: true, asOfMs: 200 }], missingDimensions: [], ranked: [],
                range: { startMs: 0, endMs: 1000, complete: true } },
        });
        const read = (modelRequests = requests, source = accounting) => result({ accounting: source,
            detail: { coverage: 'partial', modelRequests } }, 'model_misfit');
        expect(read()).toMatchObject({ status: 'finding', finding: {
            summaryCode: 'comparable_completed_request_cost_difference', coverage: 'partial',
            classification: 'cost_linked', severity: 'warning',
            evidence: expect.arrayContaining([{ kind: 'accounting', id: 'high', observedAtMs: 90 },
                { kind: 'model_comparison', id: 'light-request', observedAtMs: 200 }]),
            modelComparison: { basis: 'matched_completed_host_request_v1', sessionId: 's', modelId: 'heavy',
                candidateModelId: 'light', providerConnectionId: null, modelCost: 4, candidateCost: 1 },
            measurements: [{ metric: 'observed_cost_difference', value: 3, unit: 'currency', currency: 'USD', costKind: 'reported' }],
        } });
        expect(read([requests[0]!, { ...requests[1]!, requestIdentity: { ...requestIdentity, digest: 'c'.repeat(64) } }]).status).toBe('insufficient_evidence');
        expect(read(requests, { ...accounting, contributions: [accounting.contributions![0]!,
            { ...accounting.contributions![1]!, modelId: 'unknown' }] }).status).toBe('insufficient_evidence');
        expect(read(requests, { ...accounting, contributions: [accounting.contributions![0]!,
            { ...accounting.contributions![1]!, cost: { reportedUsd: 0, estimatedUsd: 1, currency: 'USD', costSource: 'pricing_estimate' } }] }).status).toBe('insufficient_evidence');
        expect(read(requests, { ...accounting, contributions: accounting.contributions!.map(row => ({
            ...row, cost: { ...row.cost, costSource: 'provider_reported_api_equivalent' },
        })) })).toMatchObject({ status: 'finding', finding: { classification: 'informational', severity: 'info' } });
        const partial = { ...accounting, coverage: { ...accounting.coverage!, status: 'partial' as const },
            contributions: accounting.contributions!.map(row => ({ ...row, providerConnectionId: undefined, providerAttribution: undefined })) };
        expect(read(requests, partial)).toMatchObject({ status: 'finding', finding: { coverage: 'partial',
            modelComparison: { costCoverage: 'partial', providerAttribution: 'unknown', modelCost: 4, candidateCost: 1 } } });
        expect(result({ accounting: partial, detail: { coverage: 'partial', modelRequests: requests },
            preferences: { v: 1, disabledChecks: [], modelSuggestion: 'complete_only' } }, 'model_misfit').status).toBe('insufficient_evidence');
        const account = { service: { pluginId: 'example.auth', localId: 'native' }, accountId: 'request-account' };
        const attributed = { ...accounting, contributions: accounting.contributions!.map(row => ({ ...row,
            providerSource: 'native' as const, connectedAccount: account })) };
        const observed = read(requests, attributed);
        expect(observed).toMatchObject({ status: 'finding', finding: { modelComparison: {
            modelResponseSource: { kind: 'native', connectedAccount: account },
            candidateResponseSource: { kind: 'native', connectedAccount: account }, providerConnectionId: null,
        } } });
        const richHistory = attributed.contributions.flatMap(row => Array.from({ length: 64 }, (_, index) => ({
            ...row, id: `${row.id}-${index}`, cost: { ...row.cost, reportedUsd: row.cost.reportedUsd! / 64 },
        })));
        const admitSource = vi.spyOn(UsageRequestAttributionSchema.shape.source, 'safeParse');
        try {
            const rich = read(requests, { ...attributed, contributions: richHistory });
            expect(rich).toMatchObject({ status: 'finding', finding: { modelComparison: {
                modelResponseSource: { kind: 'native', connectedAccount: account },
                candidateResponseSource: { kind: 'native', connectedAccount: account }, modelCost: 4, candidateCost: 1,
            } } });
            expect.soft(admitSource).toHaveBeenCalledTimes(2);
            admitSource.mockClear();
            const mixed = read(requests, { ...attributed, contributions: richHistory.map((row, index) =>
                index === 1 ? { ...row, providerSource: 'unknown' } : row) });
            expect(mixed).toMatchObject({ status: 'finding', finding: { modelComparison: {
                providerAttribution: 'unknown', candidateResponseSource: { kind: 'native', connectedAccount: account },
            } } });
            expect(mixed.status === 'finding' && mixed.finding.modelComparison?.modelResponseSource).toBeUndefined();
            expect(admitSource).toHaveBeenCalledTimes(2);
        } finally {
            admitSource.mockRestore();
        }
        const switched = read(requests, { ...attributed, contributions: attributed.contributions.map(row => ({ ...row,
            connectedAccount: { ...account, accountId: 'switched-request-account' } })) });
        expect(observed.status === 'finding' && switched.status === 'finding'
            && observed.finding.evidenceKey !== switched.finding.evidenceKey).toBe(true);
        const changedTarget = read(requests.map(row => ({ ...row, requestIdentity: { ...row.requestIdentity,
            selection: { ...row.requestIdentity.selection, modelId: row.turnId === 'light-turn' ? 'other-light' : 'heavy' } } })),
        { ...accounting, contributions: accounting.contributions!.map(row => row.turnId === 'light-turn' ? { ...row, modelId: 'other-light' } : row) });
        const original = read();
        expect(original.status === 'finding' && changedTarget.status === 'finding' && original.finding.evidenceKey !== changedTarget.finding.evidenceKey).toBe(true);
        // Large completed-request histories must not rescan the entire accounting history per request.
        let contributionVisits = 0;
        const history = [{ ...accounting.contributions![0]!, cost: { ...accounting.contributions![0]!.cost, reportedUsd: 100 } },
            ...accounting.contributions!, { ...accounting.contributions![0]!, sessionId: 'other-session' },
            ...Array.from({ length: 128 }, (_, index) => ({
            ...accounting.contributions![0]!, id: `unrelated-${index}`, turnId: `unrelated-${index}`,
        }))].map(row => ({ ...row, get sessionId() { contributionVisits += 1; return row.sessionId; } }));
        const large = result({ accounting: { ...accounting, contributions: history },
            detail: { coverage: 'partial', modelRequests: [...requests, ...Array.from({ length: 128 }, (_, index) => ({
                ...requests[0]!, evidenceId: `unmatched-${index}`, turnId: `unmatched-${index}`,
            }))] }, preferences: { v: 1,
                disabledChecks: USAGE_COACH_DETECTOR_IDS.filter(id => id !== 'model_misfit'), modelSuggestion: 'suggest_with_estimates' },
        }, 'model_misfit');
        expect(large).toEqual(original);
        expect(contributionVisits).toBeLessThanOrEqual(history.length * 2);
    });
    it('reports zero calls only for a complete witnessed binding window independently of the partial transcript page', () => {
        const usage: UsageMcpBindingUsage = { v: 1, evidenceId: 'mcp-window', sessionId: 's', turnId: 't', observedAtMs: 50,
            window: { startMs: 10, endMs: 50 }, coverage: 'complete' as const,
            bindings: [{ serverId: 'server', bindingId: 'binding', bindingRevision: 20, serverRevision: 10, catalogRevision: 40,
                toolCallCount: 0, schemaBytes: null }] };
        const read = (rows: readonly UsageMcpBindingUsage[]) => result({ detail: { coverage: 'partial', mcpUsage: rows } }, 'mcp_overhead');
        expect(read([usage])).toMatchObject({ status: 'finding', finding: { summaryCode: 'unused_mcp_binding_observed',
            evidence: [{ kind: 'mcp_usage', id: 'mcp-window', observedAtMs: 50 }],
            measurements: [{ metric: 'unused_mcp_bindings', value: 1, unit: 'count' }] } });
        expect(read([{ ...usage, coverage: 'partial' }]).status).toBe('insufficient_evidence');
        expect(read([{ ...usage, bindings: [{ ...usage.bindings[0]!, toolCallCount: 1 }] }]).status).toBe('no_finding');
        expect(read([usage, { ...usage, evidenceId: 'second-window', observedAtMs: 80, window: { startMs: 60, endMs: 80 },
            bindings: [{ ...usage.bindings[0]!, toolCallCount: 1 }] }]).status).toBe('no_finding');
        const old = { ...usage, evidenceId: 'old-binding-window', observedAtMs: 40, window: { startMs: 10, endMs: 40 },
            bindings: [{ ...usage.bindings[0]!, bindingRevision: 19, catalogRevision: 39, toolCallCount: 1 }] };
        expect(read([old, usage])).toMatchObject({ status: 'finding', finding: {
            evidence: [{ kind: 'mcp_usage', id: 'mcp-window', observedAtMs: 50 }] } });
        expect(read([old, { ...usage, coverage: 'partial' }]).status).toBe('insufficient_evidence');
        const sameBinding = { ...old, bindings: [{ ...old.bindings[0]!, bindingRevision: 20 }] };
        // Catalog edits elsewhere cannot erase a call witnessed for this configuration.
        expect(read([sameBinding, usage]).status).toBe('no_finding');
        const otherBinding = { ...usage, evidenceId: 'unrelated-window',
            bindings: [{ ...usage.bindings[0]!, serverId: 'other-server', bindingId: 'other-binding', catalogRevision: 41, toolCallCount: 1 }] };
        expect(read([usage, otherBinding])).toMatchObject({ status: 'finding', finding: {
            measurements: [{ metric: 'unused_mcp_bindings', value: 1, unit: 'count' }] } });
    });
    it('admits a prepared review prompt rather than an arbitrary Session birth envelope', () => {
        const input = { executionTarget: { serverId: 'home', machineId: 'machine' },
            directory: { kind: 'path', path: '/repo' }, agentTarget: { kind: 'agent',
                identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            initialInput: { text: 'Review the witnessed duplicate instruction configuration.' } };
        const prepared = UsageCoachRemedySchema.parse({ kind: 'prepared_session', input });
        expect(prepared.kind).toBe('prepared_session');
        if (prepared.kind !== 'prepared_session') throw new Error('Expected prepared review');
        expect(SessionSpawnNewInputV2Schema.safeParse(prepared.input).success).toBe(true);
        expect(UsageCoachRemedySchema.safeParse({ kind: 'prepared_session', input: { ...input,
            initialInput: { text: 'Review', structuredInput: {} } } }).success).toBe(false);
        expect(UsageCoachRemedySchema.safeParse({ kind: 'prepared_session', input: { ...input,
            initialInput: { text: '   ' } } }).success).toBe(false);
        expect(UsageCoachRemedySchema.safeParse({ kind: 'prepared_session', input: { ...input,
            title: 'Unrelated birth configuration' } }).success).toBe(false);
    });
    it('names all eleven capabilities and keeps missing detail insufficient rather than zero', () => {
        const evaluation = UsageCoachEvaluationSchema.parse(evaluateUsageCoach(base, bundledUsageModelPriceCatalog));
        expect(evaluation.evaluations.map(row => row.detectorId)).toEqual([...USAGE_COACH_DETECTOR_IDS]);
        expect(evaluation.evaluations.every(row => row.status === 'insufficient_evidence' && row.requiredEvidence.length > 0)).toBe(true);
        expect(evaluation.findings).toEqual([]);
    });
    it('distinguishes changed or necessary reads from witnessed redundant reads of unchanged content', () => {
        const read = { evidenceId: 'r1', observedAtMs: 10, turnId: 't', fileKey: 'opaque-file', selectionKey: 'all',
            versionDigest: 'v1', reason: 'required' as const };
        expect(result({ detail: { coverage: 'complete', fileReads: [read, { ...read, evidenceId: 'r2', observedAtMs: 20,
            versionDigest: 'v2', reason: 'redundant' }] } }, 'repeated_file_reads').status).toBe('no_finding');
        expect(result({ detail: { coverage: 'complete', fileReads: [read, { ...read, evidenceId: 'r2', observedAtMs: 20,
            reason: 'unknown' }] } }, 'repeated_file_reads').status).toBe('insufficient_evidence');
        const found = result({ detail: { coverage: 'complete', fileReads: [read, { ...read, evidenceId: 'r2', observedAtMs: 20,
            reason: 'redundant' }] } }, 'repeated_file_reads');
        expect(found).toMatchObject({ status: 'finding', finding: { summaryCode: 'redundant_unchanged_read_observed',
            measurements: [{ metric: 'unchanged_reads', value: 1, unit: 'count' }] } });
    });
    it('visits compaction facts once per evidence set when matching redundant reads', () => {
        const turns = 128;
        let comparisons = 0;
        const compactions = Array.from({ length: turns }, (_, index) => ({
            evidenceId: `compact-${index}`, sessionId: 'session', observedAtMs: 15,
            get turnId() { comparisons++; return `other-turn-${index}`; },
        }));
        const fileReads = Array.from({ length: turns }, (_, index) => {
            const before = { evidenceId: `read-${index}`, observedAtMs: 10, turnId: `turn-${index}`,
                fileKey: 'file', selectionKey: 'all', versionDigest: 'same', reason: 'redundant' as const };
            return [before, { ...before, evidenceId: `reread-${index}`, observedAtMs: 20 }];
        }).flat();
        const detector = result({ detail: { coverage: 'complete', compactions, fileReads } }, 'repeated_file_reads');
        expect(detector).toMatchObject({ status: 'finding', finding: { measurements: [{ value: turns }] } });
        expect(comparisons).toBeLessThanOrEqual(turns * 2);
    });
    it('reports witnessed compaction thrash without fabricating savings and deduplicates facts', () => {
        const c = { evidenceId: 'c1', observedAtMs: 10, sessionId: 's', turnId: 't', immediateRefillToLimit: true };
        const found = result({ detail: { coverage: 'partial', compactions: [c, c, { ...c, evidenceId: 'c2', observedAtMs: 20 },
            { ...c, evidenceId: 'c3', observedAtMs: 30 }] } }, 'compaction_storms');
        expect(found).toMatchObject({ status: 'finding', finding: { coverage: 'partial', summaryCode: 'compaction_thrash_observed',
            measurements: [{ metric: 'compactions', value: 3, unit: 'count' }] } });
        expect(found.status === 'finding' && Object.keys(found.finding)).not.toContain('estimatedSavings');
        expect(result({ detail: { coverage: 'complete', compactions: [c, c] } }, 'compaction_storms').status).toBe('no_finding');
    });
    it('uses paired permission times and does not infer latency from an unanswered request', () => {
        const p = { workId: 'w', requestId: 'p', requestedAtMs: 10, decidedAtMs: 40, toolId: 'shell', answeringClientCategory: null };
        expect(result({ detail: { coverage: 'complete', permissions: [{ ...p, decidedAtMs: null }] } }, 'approval_friction').status)
            .toBe('insufficient_evidence');
        expect(result({ detail: { coverage: 'complete', permissions: [p, p] } }, 'approval_friction')).toMatchObject({ status: 'finding',
            finding: { measurements: [{ metric: 'permission_wait', value: 30, unit: 'milliseconds' },
                { metric: 'permission_requests', value: 1, unit: 'count' }] } });
    });
    it('does not call idle gaps or prefix hash changes causal misses without authoritative native cause', () => {
        const cache = { evidenceId: 'cache', observedAtMs: 30, inputId: 'i', boundary: 'agent_native_request' as const,
            cacheOutcome: 'miss' as const, missCause: 'unknown' as const, cacheWriteTokens: 100,
            idleMs: 20, ttlMs: 20, prefixDigest: 'b', previousPrefixDigest: 'a' };
        expect(result({ detail: { coverage: 'complete', nativeCache: [cache] } }, 'idle_recaching').status).toBe('insufficient_evidence');
        expect(result({ detail: { coverage: 'complete', nativeCache: [cache] } }, 'cache_busting_prompt_changes').status).toBe('insufficient_evidence');
        expect(result({ detail: { coverage: 'complete', nativeCache: [{ ...cache, missCause: 'ttl_expired' }] } }, 'idle_recaching'))
            .toMatchObject({ status: 'finding', finding: { summaryCode: 'idle_cache_recreation_observed' } });
        expect(result({ detail: { coverage: 'complete', nativeCache: [{ ...cache, missCause: 'prefix_change' }] } }, 'cache_busting_prompt_changes'))
            .toMatchObject({ status: 'finding', finding: { summaryCode: 'prefix_change_cache_miss_observed' } });
        expect(result({ detail: { coverage: 'complete', nativeCache: [{ ...cache, missCause: 'ttl_expired', idleMs: null }] } }, 'idle_recaching').status)
            .toBe('insufficient_evidence');
        expect(result({ detail: { coverage: 'complete', nativeCache: [{ ...cache, missCause: 'prefix_change', previousPrefixDigest: null }] } },
            'cache_busting_prompt_changes').status).toBe('insufficient_evidence');
    });
    it('does not replace completed matched host requests with synthetic outcome assertions', () => {
        const comparison = { evidenceId: 'm', observedAtMs: 20, workloadKey: 'exact', modelId: 'a', candidateModelId: 'b',
            requiredOutcomeKey: 'checks_passed', modelOutcome: 'met' as const, candidateOutcome: 'unknown' as const,
            costKind: 'reported' as const, currency: 'USD', modelCost: 2, candidateCost: 1 };
        const unknownOutcome = { coverage: 'complete' as const, modelComparisons: [comparison] };
        const assertedOutcome = { ...unknownOutcome, modelComparisons: [{ ...comparison, candidateOutcome: 'met' }] };
        expect(result({ detail: unknownOutcome }, 'model_misfit').status).toBe('insufficient_evidence');
        expect(result({ detail: assertedOutcome }, 'model_misfit'))
            .toMatchObject({ status: 'insufficient_evidence' });
    });
    it('requires repeated failed operations and witnessed absence of progress rather than large token totals', () => {
        const l = { evidenceId: 'l1', observedAtMs: 10, turnId: 't', operationKey: 'op', errorDigest: 'error', outcome: 'failed' as const, progress: 'none' as const };
        expect(result({ detail: { coverage: 'complete', loops: [l, { ...l, evidenceId: 'l2', observedAtMs: 20, progress: 'observed' }] } }, 'anomalous_looping_usage').status).toBe('no_finding');
        expect(result({ detail: { coverage: 'complete', loops: [l, { ...l, evidenceId: 'l2', observedAtMs: 20 },
            { ...l, evidenceId: 'l3', observedAtMs: 30 }] } }, 'anomalous_looping_usage'))
            .toMatchObject({ status: 'finding', finding: { summaryCode: 'failed_loop_observed' } });
    });
    it('names actual outside-Happier native accounting without calling it unwanted or cron', () => {
        const tokens = { input: 100, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 100 };
        const accounting: UsageAnalyticsQueryResponse = { v: 1, totals: { eventCount: 1, tokens,
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } },
            coverage: { status: 'complete' as const, reasons: [], missingDimensions: [],
                sources: [{ source: 'collector', path: 'native' as const, status: 'available' as const, asOfMs: 1000, eventCount: 1 }],
                range: { startMs: 0, endMs: 1000, complete: true }, ranked: [] },
            contributions: [{ id: 'a', observedAtMs: 20, sessionId: null, turnId: null, agentId: 'agent', modelId: 'model',
                machineId: 'm', projectKey: null, workspaceId: null, source: 'collector', tokens,
                sourceContext: { path: 'native' as const, execution: 'outside' },
                cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } }] };
        const query = UsageAnalyticsQueryRequestSchema.parse({ dateRange: base.period });
        const row = accounting.contributions![0]!;
        const summarize = (contributions: NonNullable<typeof accounting.contributions>) =>
            projectUsageAnalyticsSummary({ ...accounting, contributions }, query, contributions);
        const initialAccounting = summarize([row]);
        const finding = (evaluation: ReturnType<typeof evaluateUsageCoach>) => evaluation.findings.find(row => row.detectorId === 'outside_usage')!;
        const evaluate = (input: typeof initialAccounting) => evaluateUsageCoach({ ...base, accounting: input }, bundledUsageModelPriceCatalog);
        const initial = finding(evaluate(initialAccounting));
        expect(initial).toMatchObject({ summaryCode: 'outside_happier_usage_observed',
            measurements: [{ metric: 'outside_tokens', value: 100, unit: 'tokens' }] });

        const mixed = summarize([
            { ...row, id: 'parts', tokens: { ...tokens, total: null } },
            { ...row, id: 'aggregate', tokens: { ...tokens, total: 10, measured: { total: 60, fromParts: true } } },
            { ...row, id: 'zero', tokens: { ...tokens, total: 0 } },
            { ...row, id: 'happier', sourceContext: { path: 'native', execution: 'happier' } },
        ]);
        expect(finding(evaluate(mixed))).toMatchObject({
            measurements: [{ metric: 'outside_tokens', value: 160, unit: 'tokens' }],
            evidenceSeries: [{ metric: 'outside_tokens', points: [{ value: 160 }] }],
        });
        expect(result({ accounting: { ...initialAccounting, coverage: undefined } }, 'outside_usage').status).toBe('insufficient_evidence');
        const readExecution = (execution: 'happier' | 'unknown' | undefined, complete = true) => {
            const summarized = summarize([{ ...row, sourceContext: { path: 'native', execution } }]);
            return result({ accounting: { ...summarized, coverage: { ...accounting.coverage!,
                range: { ...accounting.coverage!.range, complete } } } }, 'outside_usage');
        };
        expect(readExecution('happier').status).toBe('no_finding');
        expect(readExecution('happier', false).status).toBe('insufficient_evidence');
        expect(readExecution('unknown').status).toBe('insufficient_evidence');
        expect(readExecution(undefined).status).toBe('insufficient_evidence');

        const tokensNotMeasured = summarize([{ ...row, tokens: { input: null, output: null, reasoning: null,
            cacheRead: null, cacheWrite: null, total: null } }]);
        expect(finding(evaluate(tokensNotMeasured))).toMatchObject({ evidence: [expect.objectContaining({ kind: 'accounting' })],
            measurements: [] });
        const stored = JSON.stringify({ suppressions: [{ kind: 'dismissed', evidenceKey: initial.evidenceKey }] });
        const reloaded = UsageAnalyticsQueryResponseSchema.parse(JSON.parse(JSON.stringify(initialAccounting)));
        expect(finding(applyUsageCoachPreferences(evaluate(reloaded), JSON.parse(stored), 1_000)).state.dismissed).toBe(true);
        const later = summarize([row, { ...row, id: 'later' }]);
        const grown = finding(applyUsageCoachPreferences(evaluate(later), JSON.parse(stored), 1_000));
        expect(grown.measurements[0]!.value).toBeGreaterThan(initial.measurements[0]!.value);
        expect(grown.state.dismissed).toBe(true);
    });
    it('never proves a negative from partial detail or includes facts outside the requested period', () => {
        expect(result({ detail: { coverage: 'partial', compactions: [] } }, 'compaction_storms').status).toBe('insufficient_evidence');
        const c = { evidenceId: 'c1', observedAtMs: 1001, sessionId: 's', turnId: null };
        expect(result({ detail: { coverage: 'complete', compactions: [c, { ...c, evidenceId: 'c2' }] } }, 'compaction_storms').status).toBe('no_finding');
    });
    it('requires actual duplicate injections, not just two instruction files or overlapping portions', () => {
        expect(result({ composition: [{ ...composition, components: [component, { ...component, digest: 'b'.repeat(64) }] }] },
            'duplicated_instructions').status).toBe('insufficient_evidence');
        expect(result({ composition: [{ ...composition, components: [component, { ...component, sourceId: '2'.repeat(64), overlap: 'known' }] }] },
            'duplicated_instructions').status).toBe('insufficient_evidence');
        expect(result({ composition: [{ ...composition, components: [component, { ...component, sourceId: '2'.repeat(64) }] }] },
            'duplicated_instructions')).toMatchObject({ status: 'finding', finding: { summaryCode: 'duplicate_injection_observed',
                measurements: [{ metric: 'duplicate_injections', value: 1, unit: 'count' }, { metric: 'duplicate_bytes', value: 20, unit: 'bytes' }] } });
    });
    it('requires witnessed MCP binding inventory and calls, not schema sizes or an unloaded invocation log', () => {
        expect(result({ composition: [composition], detail: { coverage: 'complete', toolUses: [] } }, 'mcp_overhead').status).toBe('insufficient_evidence');
        const schema = { ...composition, components: [{ ...component, kind: 'mcp_schema' as const }] };
        expect(result({ composition: [schema], detail: { coverage: 'partial', toolUses: [] } }, 'mcp_overhead').status).toBe('insufficient_evidence');
        expect(result({ composition: [schema], detail: { coverage: 'complete', toolUses: [] } }, 'mcp_overhead'))
            .toMatchObject({ status: 'insufficient_evidence' });
        expect(result({ composition: [schema], detail: { coverage: 'complete', toolUses: [{ evidenceId: 'u', observedAtMs: 20,
            serverKey: component.sourceId, toolId: 'tool' }] } }, 'mcp_overhead').status).toBe('insufficient_evidence');
    });
    it('does not retain the full-window trigger without per-request context accounting', () => {
        expect(result({ composition: [{ ...composition, contextWindowTokens: 10 }] }, 'context_bloat').status).toBe('insufficient_evidence');
        const native: UsagePromptComposition = { ...composition, boundary: 'agent_native_request', coverage: 'complete_native',
            contextWindowTokens: 100, nativePrefix: { digest: 'b'.repeat(64), tokenCount: 100, tokenizerId: 'native',
                cacheOutcome: 'unknown', missCause: 'unknown', cacheReadTokens: null, cacheWriteTokens: null, ttlMs: null } };
        expect(result({ composition: [native] }, 'context_bloat').status).toBe('insufficient_evidence');
        expect(result({ compositionCoverage: 'complete', composition: [{ ...native, nativePrefix: { ...native.nativePrefix!, tokenCount: 10 } }] }, 'context_bloat').status).toBe('insufficient_evidence');
    });
    it('consumes a native context cache cause while leaving host-only prefix changes insufficient', () => {
        const previous: UsagePromptComposition = { ...composition, evidenceId: 'p1', boundary: 'agent_native_request', coverage: 'complete_native',
            nativePrefix: { digest: 'a'.repeat(64), tokenCount: 100, tokenizerId: 'native', cacheOutcome: 'hit', missCause: 'unknown',
                cacheReadTokens: 100, cacheWriteTokens: 0, ttlMs: null } };
        const changed: UsagePromptComposition = { ...previous, evidenceId: 'p2', inputId: 'i2', observedAtMs: 20,
            nativePrefix: { ...previous.nativePrefix!, digest: 'b'.repeat(64), cacheOutcome: 'miss', missCause: 'prefix_change', cacheWriteTokens: 100 } };
        expect(result({ composition: [previous, changed] }, 'cache_busting_prompt_changes'))
            .toMatchObject({ status: 'finding', finding: { summaryCode: 'prefix_change_cache_miss_observed' } });
        expect(result({ composition: [previous, { ...changed, nativePrefix: { ...changed.nativePrefix!, missCause: 'unknown' } }] },
            'cache_busting_prompt_changes').status).toBe('insufficient_evidence');
        expect(result({ composition: [composition, { ...composition, evidenceId: 'host2', observedAtMs: 20,
            components: [{ ...component, digest: 'b'.repeat(64) }] }] }, 'cache_busting_prompt_changes').status).toBe('insufficient_evidence');
    });
    it('preserves stale currentness and binds evidence identity to actual observations', () => {
        const c = { evidenceId: 'c1', observedAtMs: 10, sessionId: 's', turnId: 't', immediateRefillToLimit: true };
        const input = { detail: { coverage: 'complete' as const, compactions: [c, { ...c, evidenceId: 'c2', observedAtMs: 20 },
            { ...c, evidenceId: 'c3', observedAtMs: 30 }] } };
        const first = result(input, 'compaction_storms');
        const second = result({ ...input, currentness: 'stale' }, 'compaction_storms');
        expect(first.status).toBe('finding');
        expect(second).toMatchObject({ status: 'finding', finding: { currentness: 'stale' } });
        if (first.status === 'finding' && second.status === 'finding') expect(first.finding.evidenceKey).toBe(second.finding.evidenceKey);
        expect(UsageCoachEvaluationSchema.safeParse({ ...evaluateUsageCoach(base, bundledUsageModelPriceCatalog), arbitrary: {} }).success).toBe(false);
    });
    it('keeps open-query evidence identity stable across witnessed rereads, but not changed facts', () => {
        const query = normalizeUsageQuery({ period: { startMs: 0 }, session: 's' });
        const queryKey = getUsageQueryKey(query);
        const permission = { workId: 'w', requestId: 'approval', requestedAtMs: 10, decidedAtMs: 40,
            toolId: 'shell', answeringClientCategory: null };
        const prompt = { ...composition, components: [component, { ...component, sourceId: '2'.repeat(64) }] };
        const evidence = { composition: [prompt], detail: { coverage: 'partial' as const, permissions: [permission] } };
        const first = evaluateUsageCoach({ ...base, ...evidence, queryKey, asOfMs: 100, period: { startMs: 0, endMs: 100 } }, bundledUsageModelPriceCatalog);
        const second = evaluateUsageCoach({ ...base, ...evidence, queryKey: getUsageQueryKey(normalizeUsageQuery(query)),
            asOfMs: 200, period: { startMs: 0, endMs: 200 } }, bundledUsageModelPriceCatalog);
        const changed = evaluateUsageCoach({ ...base, queryKey, asOfMs: 200, period: { startMs: 0, endMs: 200 },
            composition: [{ ...prompt, evidenceId: 'next-prompt', observedAtMs: 20 }],
            detail: { coverage: 'partial', permissions: [{ ...permission, decidedAtMs: 50 }] } }, bundledUsageModelPriceCatalog);
        for (const detectorId of ['duplicated_instructions', 'approval_friction'] as const) {
            const key = (evaluation: typeof first) => evaluation.findings.find(row => row.detectorId === detectorId)!.evidenceKey;
            expect(key(second)).toBe(key(first));
            expect(key(changed)).not.toBe(key(first));
        }
    });
    it('keeps advice hidden when the same evidence is read with another metric or by another reader', () => {
        const evaluate = (query: Record<string, unknown>) => evaluateUsageCoach({ ...base,
            composition: [{ ...composition, components: [component, { ...component, sourceId: '2'.repeat(64) }] }],
            queryKey: getUsageQueryKey(normalizeUsageQuery({ period: { startMs: 0 }, ...query })) }, bundledUsageModelPriceCatalog);
        const read = evaluate({});
        const suppressions = [{ kind: 'dismissed' as const, evidenceKey: read.findings[0]!.evidenceKey }];
        for (const query of [{ metric: 'cost' }, { includeCoach: true, includeWorkEvidence: false, includeComparison: false }]) {
            const page = evaluate(query);
            expect(page.queryKey).not.toBe(read.queryKey);
            expect(applyUsageCoachPreferences(page, { suppressions }, 1_000).findings.map(row => row.state.dismissed)).toEqual([true]);
        }
    });
    it('refuses a serialized public result that swaps evidence, remedy identity or evaluated concepts', () => {
        // These are transport tamper cases: a typed finding must not advertise another finding's Apply.
        const value = evaluateUsageCoach({ ...base, composition: [{ ...composition, components: [component, component] }] }, bundledUsageModelPriceCatalog);
        const transport: typeof value = JSON.parse(JSON.stringify(value));
        expect(UsageCoachEvaluationSchema.safeParse({ ...evaluateUsageCoach(base, bundledUsageModelPriceCatalog), asOfMs: null, currentness: 'unknown' }).success).toBe(true);
        expect(UsageCoachEvaluationSchema.safeParse({ ...evaluateUsageCoach(base, bundledUsageModelPriceCatalog), asOfMs: null, currentness: 'current' }).success).toBe(false);
        expect(UsageCoachEvaluationSchema.safeParse({ ...transport, evaluations: transport.evaluations.slice(1) }).success).toBe(false);
        expect(UsageCoachEvaluationSchema.safeParse({ ...transport, evaluations: [transport.evaluations[0], ...transport.evaluations.slice(0, -1)] }).success).toBe(false);
        const index = transport.evaluations.findIndex(row => row.status === 'finding');
        expect(index).toBeGreaterThanOrEqual(0);
        const finding = transport.findings[0]!;
        expect(UsageCoachEvaluationSchema.safeParse({ ...transport, findings: [{ ...finding, detectorId: 'approval_friction' }] }).success).toBe(false);
        expect(UsageCoachEvaluationSchema.safeParse({ ...transport, evaluations: transport.evaluations.map((row, i) =>
            i === index ? { ...row, detectorId: 'approval_friction' } : row) }).success).toBe(false);
        expect(UsageCoachEvaluationSchema.safeParse({ ...transport, findings: [{ ...finding, evidenceKey: 'different' }] }).success).toBe(false);
        const remedy = { kind: 'model' as const, sessionId: 's', modelId: 'm' };
        const replaceFinding = (next: typeof finding) => ({ ...transport, findings: [next],
            evaluations: transport.evaluations.map(row => row.status === 'finding' ? { ...row, finding: next } : row) });
        expect(UsageCoachEvaluationSchema.safeParse(replaceFinding({ ...finding, remedy,
            action: { actionId: 'usage.coach.apply', detectorId: finding.detectorId, evidenceKey: 'wrong' } })).success).toBe(false);
        expect(UsageCoachEvaluationSchema.safeParse(replaceFinding({ ...finding, remedy })).success).toBe(false);
        expect(UsageCoachEvaluationSchema.safeParse(replaceFinding({ ...finding, queryKey: 'other-query' })).success).toBe(false);
        expect(UsageCoachEvaluationSchema.safeParse(replaceFinding({ ...finding, period: { startMs: 0, endMs: 999 } })).success).toBe(false);
        expect(UsageCoachEvaluationSchema.safeParse(replaceFinding({ ...finding, evidenceKey: 'plugin-owned-opaque-key' })).success).toBe(true);
    });
    it('applies Coach KV suppressions only to exact finding evidence and expires snooze at the explicit clock', () => {
        const evaluation = evaluateUsageCoach({ ...base, composition: [{ ...composition, components: [component, component] }] }, bundledUsageModelPriceCatalog);
        const key = evaluation.findings[0]!.evidenceKey;
        const preferences = { v: 1 as const, disabledChecks: [], modelSuggestion: 'suggest_with_estimates' as const,
            suppressions: [{ kind: 'dismissed' as const, evidenceKey: key }] };
        expect(applyUsageCoachPreferences(evaluation, preferences, 30).findings[0]!.state.dismissed).toBe(true);
        expect(applyUsageCoachPreferences(evaluation, { ...preferences, suppressions: [{ kind: 'dismissed', evidenceKey: 'different' }] }, 30)
            .findings[0]!.state.dismissed).toBe(false);
        const snoozed = { ...preferences, suppressions: [{ kind: 'snoozed' as const, evidenceKey: key, untilMs: 40 }] };
        expect(applyUsageCoachPreferences(evaluation, snoozed, 30).findings[0]!.state.snoozedUntilMs).toBe(40);
        expect(applyUsageCoachPreferences(evaluation, snoozed, 40).findings[0]!.state.snoozedUntilMs).toBeNull();
        const changed = evaluateUsageCoach({ ...base, composition: [{ ...composition, evidenceId: 'changed', components: [component, component] }] }, bundledUsageModelPriceCatalog);
        expect(applyUsageCoachPreferences(changed, preferences, 30).findings[0]!.state.dismissed).toBe(false);
    });
});
